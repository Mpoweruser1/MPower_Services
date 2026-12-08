// grievance/useCitizenAuth.js
import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabaseClient';
import { fetchCitizenProfile, createCitizenProfile } from './grievanceApi';

export function useCitizenAuth(appId) {
  const [session, setSession] = useState(null);
  const [citizen, setCitizen] = useState(null);
  const [isStaffAccount, setIsStaffAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [otpSent, setOtpSent] = useState(false);
  const [pendingPhone, setPendingPhone] = useState(null);
  const [error, setError] = useState(null);
  // Tracks whether verifyOtp() is actively handling a login right now.
  // The session-triggered effect below fires the instant
  // signInAnonymously() succeeds — before the relink (inside verify-otp)
  // has even run — and its own fetchCitizenProfile call was racing
  // against verifyOtp()'s own explicit re-fetch afterward. Whichever
  // one happened to resolve LAST silently won, with no guarantee that
  // was the correct, post-relink one — this is what made the fix work
  // sometimes and not others. While this ref is true, the automatic
  // effect skips its own fetch entirely, leaving verifyOtp() as the
  // sole authority over citizen state during login.
  const verifyingRef = useRef(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) {
      setCitizen(null);
      setIsStaffAccount(null);
      setLoading(false);
      return;
    }
    if (verifyingRef.current) return;
    setLoading(true);

    // Block staff accounts from the citizen flow entirely — this is
    // the actual fix. Supabase Auth sessions are global across the
    // whole app; without this check, any already-logged-in staff
    // member (School principal, Hospital doctor, anyone) landing on
    // this page got silently treated as "a citizen with no profile
    // yet" and could complete citizen registration using their own
    // staff login.
    supabase
      .from('users')
      .select('id')
      .eq('auth_id', session.user.id)
      .maybeSingle()
      .then(({ data: staffRow }) => {
        if (staffRow) {
          setIsStaffAccount(true);
          setCitizen(null);
          setLoading(false);
          return;
        }
        setIsStaffAccount(false);
        fetchCitizenProfile(session.user.id)
          .then(setCitizen)
          .catch((e) => setError(e.message))
          .finally(() => setLoading(false));
      });
  }, [session]);

  // TEMPORARY TEST BYPASS — added 1-8-2026, remove or re-verify before
  // any production use. Twilio's WhatsApp account is currently in
  // Sandbox mode (error 63015), which blocks OTP delivery to any real
  // citizen who hasn't manually joined the Sandbox — this exists only
  // to unblock local testing of everything else in CTS while that
  // Twilio/WhatsApp production-access decision is still pending.
  // Gated by TWO separate conditions, both required:
  //   1. import.meta.env.DEV — true only for `npm run dev`; Vite
  //      forces this false in any production build automatically, so
  //      this can never be active on a real deployed site by accident.
  //   2. VITE_SKIP_OTP=true — must be explicitly set in a local
  //      .env.local file (not committed to git), so it's off by
  //      default even in local dev unless deliberately turned on.
  const OTP_BYPASS_ACTIVE = import.meta.env.DEV && import.meta.env.VITE_SKIP_OTP === 'true';

  // Step 1: send OTP via custom WhatsApp edge function
  const requestOtp = useCallback(async (phone) => {
    setError(null);

    if (OTP_BYPASS_ACTIVE) {
      setPendingPhone(phone);
      setOtpSent(true);
      return true;
    }

    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/send-otp`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
          },
          body: JSON.stringify({ phone, purpose: 'citizen_login' }),
        }
      );
      const data = await res.json();
      if (!data?.sent) {
        setError(data?.error || 'Failed to send OTP. Please try again.');
        return false;
      }
      setPendingPhone(phone);
      setOtpSent(true);
      return true;
    } catch (err) {
      setError('Failed to send OTP. Please try again.');
      return false;
    }
  }, []);

  // Step 2: verify OTP via custom edge function, then create anonymous session
  const verifyOtp = useCallback(async (phone, token) => {
    setError(null);
    verifyingRef.current = true;

    // Set true the moment the server confirms the code. Until then, any
    // failure must cancel the temporary session created below.
    let verified = false;

    // The temporary (anonymous) session is created BEFORE the code is
    // checked — see the long note further down for why. But a session
    // that exists is treated by the page as "logged in", so if the code
    // turns out wrong, that session must be cancelled or the person walks
    // straight past the login screen to the registration form (found in
    // testing on 2-10-2026: a wrong code still let the person in, and the
    // "Invalid OTP" message vanished with the login screen).
    const cancelTempSession = async () => {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch {
        // nothing more can be done; state below is cleared regardless
      }
      setCitizen(null);
      setSession(null);
    };

    try {
      if (OTP_BYPASS_ACTIVE) {
        const { data: authData, error: anonErr } = await supabase.auth.signInAnonymously();
        if (anonErr) {
          setError('Login failed. Please try again.');
          return false;
        }
        await supabase.auth.updateUser({ data: { phone, verified_phone: phone } });

        // Previously this branch stopped here — meaning the bypass
        // path never called verify-otp at all, and therefore never ran
        // its relink logic either. Every bypass login created a fresh,
        // disconnected identity, even for a real returning citizen —
        // the exact same class of bug the 5-8/6-8 fix already solved
        // for the real OTP path. Sending bypassOtp:true here reaches
        // the same server-side relink code real logins use, so testing
        // now behaves the same way production does.
        const res = await fetch(
          `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verify-otp`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${authData.session?.access_token}`,
            },
            body: JSON.stringify({
              phone, purpose: 'citizen_login', bypassOtp: true,
              newAuthId: authData.user.id, appId,
            }),
          }
        );
        const data = await res.json();
        if (!data?.verified) {
          await cancelTempSession();
          setError(data?.error || 'Login failed. Please try again.');
          return false;
        }
        // The server has stamped this session as verified (app_metadata).
        // Ask for a fresh token so the stamp is carried in it — the
        // database rules read it from the token. Only after that does the
        // session count as verified; a failure here lands in the catch
        // below, which cancels the temporary session cleanly.
        const { error: refreshErr } = await supabase.auth.refreshSession();
        if (refreshErr) throw refreshErr;
        verified = true;

        const relinkedCitizen = await fetchCitizenProfile(authData.user.id);
        if (relinkedCitizen) setCitizen(relinkedCitizen);
        return true;
      }

      // The anonymous session is created FIRST, before OTP verification —
      // not after — so verify-otp can be given a real, current auth.uid()
      // to work with. Previously this happened the other way round, which
      // meant every fresh login created a brand-new, disconnected identity
      // with zero link to the citizen's existing profile or past
      // complaints — they'd genuinely disappear from that citizen's own
      // view (though never from admin's, since admin isn't scoped this
      // way) even though nothing was actually deleted.
      const { data: authData, error: anonErr } = await supabase.auth.signInAnonymously();
      if (anonErr) {
        setError('Login failed. Please try again.');
        return false;
      }

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verify-otp`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // The caller's OWN session token, so verify-otp can confirm that
            // newAuthId really is this session (W3, 08-12-2026).
            'Authorization': `Bearer ${authData.session?.access_token}`,
          },
          body: JSON.stringify({
            phone, otp: token, purpose: 'citizen_login',
            newAuthId: authData.user.id, appId,
          }),
        }
      );
      const data = await res.json();
      if (!data?.verified) {
        await cancelTempSession();
        // 429 = too many wrong tries; the server's own wording tells the
        // person to ask for a new code, which "Invalid OTP" would not.
        setError(
          res.status === 429
            ? (data?.error || 'Too many incorrect attempts. Please request a new code.')
            : 'Invalid or expired OTP. Please try again.'
        );
        return false;
      }
      // The server has stamped this session as verified (app_metadata).
      // Ask for a fresh token so the stamp is carried in it — the
      // database rules read it from the token. Only after that does the
      // session count as verified; a failure here lands in the catch
      // below, which cancels the temporary session cleanly.
      const { error: refreshErr } = await supabase.auth.refreshSession();
      if (refreshErr) throw refreshErr;
      verified = true;

      // user_metadata is kept for the profile form (phone fallback after a
      // reload). It is NOT proof of anything: the person can edit it.
      await supabase.auth.updateUser({
        data: { phone, verified_phone: phone },
      });

      // The onAuthStateChange listener elsewhere in this hook fires the
      // MOMENT signInAnonymously() succeeds — before this verify-otp
      // call (and the relink inside it) has even finished. That earlier
      // fetch correctly finds nothing yet and sets citizen to null, and
      // nothing re-checks afterward once the relink actually completes
      // a moment later. Re-fetching explicitly here, now that the
      // relink is genuinely done, is what actually picks up a returning
      // citizen's real profile instead of asking them to register again
      // every single time.
      const relinkedCitizen = await fetchCitizenProfile(authData.user.id);
      if (relinkedCitizen) setCitizen(relinkedCitizen);

      return true;
    } catch (err) {
      // A failure BEFORE the server confirmed the code (network drop,
      // bad reply) must not leave a session behind. A failure AFTER
      // confirmation (e.g. loading the profile) must not log out someone
      // who did verify.
      if (!verified) await cancelTempSession();
      setError('Verification failed. Please try again.');
      return false;
    } finally {
      // Guaranteed to run on every exit path — success, early return,
      // or a thrown error — so the automatic session-fetch effect
      // reliably resumes normal behavior for any future session change,
      // not just the ones that happen to reach the end of the try block.
      verifyingRef.current = false;
    }
  }, [appId]);
  // Step 3: create citizen profile on first login
  const registerProfile = useCallback(
    async (profile) => {
      if (!session) return null;
      const phone = pendingPhone || session.user?.user_metadata?.phone;
      const created = await createCitizenProfile({
        auth_id: session.user.id,
        app_id: appId,
        phone,
        ...profile,
      });
      setCitizen(created);
      return created;
    },
    [session, appId, pendingPhone]
  );

  // Lets the person go back to the phone-entry screen if they typed the
  // wrong number, or need to fully re-enter to trigger a resend — there
  // was previously no way back at all once the code screen showed.
  const resetOtp = useCallback(() => {
    setOtpSent(false);
    setPendingPhone(null);
    setError(null);
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    setCitizen(null);
    setSession(null);
    setPendingPhone(null);
  }, []);

  // A session only counts as "logged in" once the code was confirmed.
  // verifyOtp() creates a TEMPORARY session before it checks the code, so
  // "a session exists" is not enough: treating it as logged in made the
  // page swap away from the login screen mid-verification, wiping the
  // phone number typed there and hiding the "wrong code" message (and a
  // wrong code still reached the registration form). The proof is
  // app_metadata.verified_phone, written by verify-otp (server side) after
  // a correct code — NOT user_metadata, which the person can edit from the
  // browser. The database rules in 011_citizen_verified_lock.sql check the
  // same stamp, so what the screen shows and what the database allows agree.
  const isVerifiedSession = !!session?.user?.app_metadata?.verified_phone;

  return {
    session,
    citizen,
    isStaffAccount,
    loading,
    otpSent,
    error,
    isAuthenticated: !!session && !isStaffAccount && isVerifiedSession,
    needsProfile: !!session && !citizen && !loading && !isStaffAccount && isVerifiedSession,
    otpBypassActive: OTP_BYPASS_ACTIVE,
    requestOtp,
    verifyOtp,
    resetOtp,
    registerProfile,
    signOut,
  };
}