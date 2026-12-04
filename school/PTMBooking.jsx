// website/pages/PTMBooking.jsx — parent verification version
// Public page, no login — matches PayFee.jsx's pattern, since there's no parent
// portal anywhere in this app. The meeting link (a real UUID, shared only via
// WhatsApp) opens the page, but it is no longer enough to book: the parent must
// also give the child's admission number (or SID) AND the last 4 digits of the
// phone number the school has on record. Everything is checked on the server by
// ptm_verify_student() and book_ptm_slot(); the page never lists children.
import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { supabase } from '../../lib/supabaseClient';

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff' },
  inner: { maxWidth: 480, margin: '0 auto', padding: '32px 20px' },
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 20, marginBottom: 16 },
  input: { width: '100%', padding: '12px 14px', background: '#111113', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, fontSize: 15, color: '#fff', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' },
  label: { display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.5)', marginBottom: 6 },
};

// Slot times are shown in Indian time whatever the parent's phone is set to.
const fmtTime = (t) => new Date(t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const fmtDate = (d, opts) => new Date(d).toLocaleDateString('en-IN', { ...opts, timeZone: 'Asia/Kolkata' });

export default function PTMBooking() {
  const { sessionId } = useParams();
  const [session, setSession]   = useState(null);
  const [loading, setLoading]   = useState(true);
  const [sidInput, setSidInput] = useState('');
  const [last4, setLast4]       = useState('');
  const [checking, setChecking] = useState(false);
  const [student, setStudent]   = useState(null);   // { id, full_name, booked_slot_time }
  const [slots, setSlots]       = useState([]);
  const [booking, setBooking]   = useState(false);
  const [booked, setBooked]     = useState(null);   // { slot_time }
  const [error, setError]       = useState('');

  useEffect(() => {
    if (sessionId) loadSession();
  }, [sessionId]);

  async function loadSession() {
    setLoading(true);
    // The meeting comes from a function that returns only what a parent needs.
    const { data, error: sessErr } = await supabase.rpc('ptm_get_session', { p_session_id: sessionId }).maybeSingle();
    if (sessErr) console.error('Loading meeting failed:', sessErr);
    setSession(data || null);
    if (data?.is_open) loadSlots();
    setLoading(false);
  }

  async function loadSlots() {
    const { data, error: slotErr } = await supabase.rpc('ptm_open_slots', { p_session_id: sessionId });
    if (slotErr) console.error('Loading slots failed:', slotErr);
    setSlots(data || []);
  }

  async function verify(e) {
    if (e) e.preventDefault();
    setError('');
    if (!sidInput.trim()) { setError("Enter your child's admission number."); return; }
    if (!/^\d{4}$/.test(last4)) { setError('Enter the last 4 digits of the phone number registered with the school.'); return; }
    setChecking(true);
    const { data, error: verErr } = await supabase.rpc('ptm_verify_student', {
      p_session_id: sessionId, p_sid: sidInput.trim(), p_phone_last4: last4,
    });
    setChecking(false);
    if (verErr) {
      console.error('Verifying child failed:', verErr);
      setError(/too many attempts/i.test(verErr.message || '') ? verErr.message : 'Something went wrong. Please try again.');
      return;
    }
    const row = (data || [])[0];
    if (!row) {
      setError("We couldn't match these details. Check the admission number and the last 4 digits of the phone number the school has on record — or contact the school.");
      return;
    }
    setStudent({ id: row.student_id, full_name: row.full_name, booked_slot_time: row.booked_slot_time });
    loadSlots();
  }

  async function bookSlot(slotId) {
    setError('');
    setBooking(true);
    // book_ptm_slot checks the child and phone digits again, books only an OPEN slot,
    // allows one slot per child, and answers with a status.
    const { data, error: bookErr } = await supabase
      .rpc('book_ptm_slot', { p_slot_id: slotId, p_student_id: student.id, p_phone_last4: last4 })
      .maybeSingle();
    setBooking(false);

    if (bookErr) {
      console.error('Booking slot failed:', bookErr);
      setError('Could not book this slot. Please try again.');
      loadSlots();
      return;
    }
    switch (data?.status) {
      case 'booked':
        setBooked({ slot_time: data.slot_time });
        return;
      case 'already_booked':
        setError('This child already has a slot in this meeting.');
        verify();
        return;
      case 'taken':
        setError('That slot was just taken by someone else — please pick another.');
        break;
      case 'closed':
        setError('This meeting is over, so bookings are closed.');
        break;
      case 'too_many':
        setError('Too many wrong attempts. Please try again later or contact the school.');
        break;
      default:
        setError("We couldn't confirm your details. Please go back and enter them again.");
    }
    loadSlots();
  }

  if (loading) return <div style={S.page}><p style={{ textAlign: 'center', padding: 60, color: 'rgba(255,255,255,0.3)' }}>Loading...</p></div>;
  if (!session) return <div style={S.page}><div style={S.inner}><p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.5)' }}>This meeting link isn't valid or has expired.</p></div></div>;

  return (
    <div style={S.page}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>
      <div style={S.inner}>
        <div style={{ marginBottom: 24, textAlign: 'center' }}>
          <p style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.4)', letterSpacing: 1, textTransform: 'uppercase' }}>Parent-Teacher Meeting</p>
          <h1 style={{ margin: '6px 0 0', fontSize: 20, fontWeight: 600 }}>{session.title}</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'rgba(255,255,255,0.5)' }}>
            {session.class_name || 'Whole school'} · {fmtDate(session.session_date, { day: 'numeric', month: 'long', year: 'numeric' })}
          </p>
        </div>

        {!session.is_open ? (
          <div style={S.card}>
            <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.5)', fontSize: 14, margin: 0 }}>This meeting is over, so bookings are closed.</p>
          </div>
        ) : booked ? (
          <div style={{ ...S.card, textAlign: 'center', border: '1px solid rgba(106,170,144,0.3)' }}>
            <p style={{ fontSize: 32, marginBottom: 10 }}>✅</p>
            <p style={{ fontSize: 15, fontWeight: 600, color: '#6AAA90', margin: 0 }}>Slot booked!</p>
            <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.6)', marginTop: 8 }}>
              {student.full_name}: {fmtTime(booked.slot_time)} on {fmtDate(session.session_date, { day: 'numeric', month: 'long' })}
            </p>
          </div>
        ) : !student ? (
          <form style={S.card} onSubmit={verify}>
            <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>Enter your child's details to see available times</p>
            {error && (
              <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: '#E05A5A' }}>
                {error}
              </div>
            )}
            <label htmlFor="ptm-book-sid" style={S.label}>Admission number</label>
            <input id="ptm-book-sid" name="ptm-book-sid" value={sidInput} onChange={(e) => setSidInput(e.target.value)} placeholder="e.g. ADM-123" style={{ ...S.input, marginBottom: 14 }} autoFocus autoComplete="off" />
            <label htmlFor="ptm-book-last4" style={S.label}>Last 4 digits of the phone number registered with the school</label>
            <input id="ptm-book-last4" name="ptm-book-last4" value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="4 digits" inputMode="numeric" maxLength={4} style={{ ...S.input, marginBottom: 16 }} autoComplete="off" />
            <button type="submit" disabled={checking}
              style={{ width: '100%', padding: 12, border: 'none', borderRadius: 8, background: checking ? 'rgba(255,255,255,0.08)' : '#E8A020', color: checking ? 'rgba(255,255,255,0.3)' : '#111113', fontWeight: 700, fontSize: 15, cursor: checking ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
              {checking ? 'Checking...' : 'Continue'}
            </button>
          </form>
        ) : (
          <>
            <div style={{ ...S.card, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <p style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{student.full_name}</p>
              <button onClick={() => { setStudent(null); setLast4(''); setSidInput(''); setError(''); }}
                style={{ background: 'none', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: 'rgba(255,255,255,0.5)', padding: '4px 10px', fontSize: 12, cursor: 'pointer' }}>Change</button>
            </div>

            {error && (
              <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: '#E05A5A' }}>
                {error}
              </div>
            )}

            {student.booked_slot_time ? (
              <div style={{ ...S.card, textAlign: 'center', border: '1px solid rgba(106,170,144,0.3)' }}>
                <p style={{ fontSize: 15, fontWeight: 600, color: '#6AAA90', margin: 0 }}>Already booked</p>
                <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.6)', marginTop: 8 }}>
                  {fmtTime(student.booked_slot_time)} on {fmtDate(session.session_date, { day: 'numeric', month: 'long' })}
                </p>
                <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginTop: 8 }}>To change the time, please contact the school.</p>
              </div>
            ) : slots.length === 0 ? (
              <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.4)', fontSize: 14, padding: 20 }}>No open slots left — please contact the school directly.</p>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {slots.map((slot) => (
                  <button key={slot.id} onClick={() => bookSlot(slot.id)} disabled={booking}
                    style={{ padding: 12, border: '1px solid rgba(232,160,32,0.3)', borderRadius: 8, background: 'rgba(232,160,32,0.08)', color: '#E8A020', cursor: booking ? 'not-allowed' : 'pointer', fontSize: 14, fontWeight: 600, fontFamily: 'inherit' }}>
                    {fmtTime(slot.slot_time)}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
