// website/pages/PortalDashboard.jsx — FINAL
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabaseClient';
import { useTenant } from '../../context/TenantContext';

const SCHOOL_LINKS = [
  { label: 'Dashboard',            path: '/school/dashboard',      icon: '📊' },
  { label: 'Student Admission',    path: '/school/admission',      icon: '👤' },
  { label: 'Manage Classes',       path: '/school/classes', icon: '🏫' },
  { label: 'Attendance',           path: '/school/attendance',     icon: '✅' },
  { label: 'Fee Collection',       path: '/school/fee-collection', icon: '💰' },
  { label: 'Transfer Certificate', path: '/school/tc',             icon: '📄' },
  { label: 'Certificates',         path: '/school/certificates',   icon: '🎓' },
  { label: 'Transport',            path: '/school/transport',      icon: '🚌' },
  { label: 'Hostel',               path: '/school/hostel',         icon: '🏠' },
  { label: 'Activities & Coaching',path: '/school/activities',     icon: '⚽' },
  { label: 'Reports & Search',     path: '/school/reports',        icon: '🔍' },
];

const HOSPITAL_LINKS = [
  { label: 'Dashboard',            path: '/hospital/dashboard',    icon: '📊' },
  { label: 'Patient Registration', path: '/hospital/patients/new', icon: '🧑‍⚕️' },
  { label: 'OPD Visit',            path: '/hospital/opd',          icon: '🩺' },
  { label: 'Billing',              path: '/hospital/billing',      icon: '💳' },
  { label: 'IPD / Bed Management', path: '/hospital/ipd',          icon: '🛏️' },
  { label: 'Lab Reports',          path: '/hospital/lab',          icon: '🔬' },
];

const CONTROL_LINKS = [
  { label: 'Clients',      path: '/control/clients',       icon: '👥' },
  { label: 'Tickets',      path: '/control/tickets',       icon: '🎫' },
  { label: 'Billing',      path: '/control/billing',       icon: '💳' },
  { label: 'Onboarding',   path: '/control/onboarding',    icon: '🚀' },
  { label: 'Requests',     path: '/control/modifications', icon: '✏️' },
  { label: 'Help Admin',   path: '/control/help-admin',    icon: '📚' },
  { label: 'Access',       path: '/control/access',        icon: '🔐' },
  { label: 'Security',     path: '/control/security',      icon: '🛡️' },
];

// In PortalDashboard.jsx — replace grievanceLinks function
function grievanceLinks(role, appInfo) {
  // Get state slug from app info
  const stateName = appInfo?.state_name || 'Andhra Pradesh';
  const slug = stateName.toLowerCase().replace(/ /g, '-');
  
  const links = [
    { label: 'Complaint Queue', path: `/grievance/${slug}/staff`,   icon: '📋' },
    { label: 'Reports',         path: `/grievance/${slug}/reports`, icon: '📈' },
  ];
  if (role === 'grievance_admin') {
    links.splice(1, 0, {
      label: 'Verification Queue',
      path:  `/grievance/${slug}/admin`,
      icon:  '✅',
    });
  }
  return links;
}

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff' },
  inner: { maxWidth: 640, margin: '0 auto', padding: '32px 20px 40px' },
};

export default function PortalDashboard() {
  const { session, tenant, loading: tenantLoading } = useTenant();
  const [appInfo, setAppInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  // null = not checked yet; number = how many classes this school has
  const [classCount, setClassCount] = useState(null);

  useEffect(() => {
    async function loadAppInfo() {
      if (!tenant?.appId) { setLoading(false); return; }
      const { data } = await supabase
        .from('apps')
        .select('app_type, org_name, subscription_tier, state_name')
        .eq('id', tenant.appId)
        .single();
      setAppInfo(data);
      // A school with no classes cannot admit students yet — used to show
      // the "Finish setting up" box below. A failed count stays null (no box).
      if ((data?.app_type || tenant?.appType) === 'school') {
        const { count, error: countErr } = await supabase
          .from('classes')
          .select('id', { count: 'exact', head: true })
          .eq('app_id', tenant.appId);
        if (!countErr) setClassCount(count ?? 0);
      }
      setLoading(false);
    }
    if (!tenantLoading) loadAppInfo();
  }, [tenant, tenantLoading]);

  if (tenantLoading || loading) {
    return (
      <div style={{ ...S.page, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
        <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 13 }}>Loading your dashboard...</p>
      </div>
    );
  }

  if (!tenant) {
    // A real (non-anonymous) login that has no school record behind it —
    // typically a registration that did not finish. Say so honestly
    // instead of "not logged in" (the top bar still shows Sign out).
    const signedInNoSchool = !!session && !session.user?.is_anonymous;
    return (
      <div style={{ ...S.page, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
        <div style={{ textAlign: 'center', maxWidth: 360, padding: '0 20px' }}>
          {signedInNoSchool ? (
            <>
              <p style={{ fontSize: 15, fontWeight: 600, color: '#fff', margin: '0 0 8px' }}>Your account is not linked to a school or hospital yet.</p>
              <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6, margin: '0 0 14px' }}>
                Your sign-up may not have finished. Use Sign out at the top right, then register again, or contact support.
              </p>
              <Link to="/registration" style={{ color: '#E8A020' }}>Register again →</Link>
            </>
          ) : (
            <>
              <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.5)' }}>You are not logged in.</p>
              <Link to="/portal/login" style={{ color: '#E8A020' }}>Go to login →</Link>
            </>
          )}
        </div>
      </div>
    );
  }

  const appType = appInfo?.app_type || tenant?.appType;

  const isSchool    = appType === 'school';
  const isHospital  = appType === 'hospital';
  const isGrievance = appType === 'grievance' || appType === 'government';
  const isControl   = ['developer', 'support'].includes(tenant.role);

  const links = isControl   ? CONTROL_LINKS
              : isHospital  ? HOSPITAL_LINKS
              : isGrievance ? grievanceLinks(tenant.role, appInfo)
              : isSchool    ? SCHOOL_LINKS
              : [];   // unknown product: show nothing rather than guess School

  const sectorBadge = isControl   ? { icon: '🖥️',  label: 'Control Panel',      color: '#9B7FE8' }
                    : isHospital  ? { icon: '🏥',  label: 'Hospital',            color: '#5A9ADF' }
                    : isGrievance ? { icon: '🏛️', label: 'Complaint Tracking',  color: '#E8A020' }
                    : isSchool    ? { icon: '🏫',  label: 'School',              color: '#6AAA90' }
                    :               { icon: '⚠️',  label: 'Account not set up',  color: '#9A9A9A' };

  const trialDaysLeft = tenant?.trialEndsAt
    ? Math.max(0, Math.ceil((new Date(tenant.trialEndsAt) - Date.now()) / 86400000))
    : null;

  const isPrincipalOrDoctor = ['principal', 'doctor', 'grievance_admin'].includes(tenant.role);

  // Same state → slug derivation as grievanceLinks() above, so the
  // citizen-portal share link below points at this tenant's actual
  // state instead of a hardcoded default.
  const citizenPortalSlug = (appInfo?.state_name || 'Andhra Pradesh').toLowerCase().replace(/ /g, '-');

  return (
    <div style={S.page}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>

      {/* Own top bar removed -- App.jsx's shared TopNav.jsx already
          renders above this page for every /portal/dashboard visit
          (it was never excluded from showNav), so this page had two
          different-looking headers stacked on top of each other.
          TopNav already provides logo/Home, module badge, user name +
          role, and sign-out with a confirm step -- strictly more than
          this local bar had. */}

      <div style={S.inner}>
        {/* Header */}
        <div style={{ marginBottom: 24 }}>
          <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', margin: '0 0 4px' }}>Welcome back</p>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: '#fff', margin: '0 0 4px', letterSpacing: -0.5 }}>
            {appInfo?.org_name || tenant?.orgName || 'Dashboard'}
          </h1>
          <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', margin: 0 }}>
            {tenant?.fullName && `${tenant.fullName} · `}{tenant?.role}
          </p>
        </div>

        {/* Badges */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 24, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, padding: '4px 12px', borderRadius: 20, background: `${sectorBadge.color}15`, color: sectorBadge.color, fontWeight: 500 }}>
            {sectorBadge.icon} {sectorBadge.label}
          </span>
          <span style={{ fontSize: 12, padding: '4px 12px', borderRadius: 20, background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.5)', textTransform: 'capitalize' }}>
            {tenant?.tier || 'basic'} tier
          </span>
          {tenant?.clientStatus === 'trial' && trialDaysLeft !== null && (
            <span style={{ fontSize: 12, padding: '4px 12px', borderRadius: 20, background: trialDaysLeft <= 7 ? 'rgba(224,90,90,0.12)' : 'rgba(232,160,32,0.12)', color: trialDaysLeft <= 7 ? '#E05A5A' : '#E8A020' }}>
              ⏰ {trialDaysLeft} days left in trial
            </span>
          )}
        </div>

        {/* First-time setup — principal of a school that has no classes yet */}
        {isSchool && tenant.role === 'principal' && classCount === 0 && (
          <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.15)', borderRadius: 12, padding: '14px 16px', marginBottom: 24 }}>
            <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 500, color: '#E8A020' }}>
              🚀 Finish setting up your school
            </p>
            <p style={{ margin: '0 0 10px', fontSize: 12, color: 'rgba(255,255,255,0.4)', lineHeight: 1.6 }}>
              Your school has no classes yet, so students cannot be admitted. The setup wizard takes a few minutes.
            </p>
            <Link to="/portal/setup"
              style={{ fontSize: 13, color: '#E8A020', textDecoration: 'none', fontWeight: 500 }}>
              Open setup wizard →
            </Link>
          </div>
        )}

        {/* Quick access */}
        <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 14 }}>
          Quick access
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10, marginBottom: 24 }}>
          {links.map((link) => (
            <Link key={link.path} to={link.path}
              style={{ display: 'block', padding: 16, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', textDecoration: 'none', background: '#161618', textAlign: 'center' }}>
              <span style={{ fontSize: 26, display: 'block', marginBottom: 8 }}>{link.icon}</span>
              <span style={{ fontSize: 12, fontWeight: 500, color: '#fff', lineHeight: 1.3 }}>{link.label}</span>
            </Link>
          ))}
        </div>

        {links.length === 0 && (
          <div style={{ background: 'rgba(224,90,90,0.06)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 12, padding: '14px 16px', marginBottom: 16, fontSize: 13, color: 'rgba(255,255,255,0.6)', lineHeight: 1.6 }}>
            We could not tell which MPower product this account belongs to, so no menu is shown. Please contact support.
          </div>
        )}

        {/* Corrections link — principal/doctor/admin only */}
        {isPrincipalOrDoctor && (
          <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.15)', borderRadius: 12, padding: '14px 16px', marginBottom: 16 }}>
            <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 500, color: '#E8A020' }}>
              ✏️ Data corrections & deletions
            </p>
            <p style={{ margin: '0 0 10px', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
              Review and approve correction requests from staff
            </p>
            <Link to="/corrections"
              style={{ fontSize: 13, color: '#E8A020', textDecoration: 'none', fontWeight: 500 }}>
              Open corrections queue →
            </Link>
          </div>
        )}

        {/* Grievance citizen portal link */}
        {isGrievance && (
          <div style={{ background: 'rgba(90,154,223,0.06)', border: '1px solid rgba(90,154,223,0.15)', borderRadius: 12, padding: '14px 16px', marginBottom: 16 }}>
            <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 500, color: '#5A9ADF' }}>
              🏛️ Citizen Portal
            </p>
            <p style={{ margin: '0 0 10px', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
              Share this link with citizens to file complaints
            </p>
            <Link to={`/grievance/${citizenPortalSlug}/citizen`}
              style={{ fontSize: 13, color: '#5A9ADF', textDecoration: 'none', fontWeight: 500 }}>
              /grievance/{citizenPortalSlug}/citizen →
            </Link>
          </div>
        )}

        {/* Setup link — if first time */}
        <div style={{ background: '#161618', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: '14px 16px', fontSize: 12, color: 'rgba(255,255,255,0.4)', lineHeight: 1.7 }}>
          Need help getting started?{' '}
          <Link to="/portal/setup" style={{ color: '#E8A020', textDecoration: 'none' }}>
            Open setup wizard →
          </Link>
          {' '}or contact support.
        </div>
      </div>
    </div>
  );
}