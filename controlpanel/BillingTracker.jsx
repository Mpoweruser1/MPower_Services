// controlpanel/BillingTracker.jsx — FINAL
// 11 Dec 2026: every "today", "this month" and "overdue" decision now uses
// Indian time (IST). Before, these used UTC, so between midnight and 5:30 am
// IST the invoice month, due date, paid date and "collected this month" came
// out a day (or month) behind, and an invoice showed Overdue all day on its
// own due date. Nothing else in this file changed.
import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../lib/supabaseClient';
import { useTenant } from '../context/TenantContext';
import ControlPanelNav from '../shared/ControlPanelNav';
import BugReporter from '../shared/BugReporter';
import PayButton from '../shared/PayButton';

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff', paddingBottom: 100 },
  inner: { maxWidth: 720, margin: '0 auto', padding: '24px 20px' },
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 18, marginBottom: 10 },
  stat: { background: '#111113', borderRadius: 10, padding: 14, textAlign: 'center', border: '1px solid rgba(255,255,255,0.05)' },
};

const PAYMENT_STATUS = {
  paid:    { color: '#6AAA90', bg: 'rgba(106,170,144,0.12)', label: 'Paid' },
  pending: { color: '#E8A020', bg: 'rgba(232,160,32,0.12)',  label: 'Pending' },
  overdue: { color: '#E05A5A', bg: 'rgba(224,90,90,0.12)',   label: 'Overdue' },
};

// Today's date in Indian time as 'YYYY-MM-DD'. Dates here are plain calendar
// dates, so they are compared as text ('2026-12-11' < '2026-12-12').
function istToday() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
// A calendar date plus a number of days, as 'YYYY-MM-DD' (no time zone involved).
function addDaysTo(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// TIER_PRICES used to be hardcoded here — a price list completely
// disconnected from Pricing.jsx (the one customers actually see), and
// wrong at every tier (e.g. basic ₹299 here vs ₹999/₹1,499 shown to
// customers depending on module). It also had no concept of module at
// all, so a School and a Hospital client on the same tier name were
// silently charged the same amount. pricing_plans is now the only
// place any price is defined, keyed by module AND tier together.

export default function BillingTracker() {
  const { tenant } = useTenant();
  const [clients, setClients] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [pricingMap, setPricingMap] = useState({}); // `${module}_${tier}` -> price, for fast lookups
  const [pricingPlans, setPricingPlans] = useState([]); // full rows, for the Manage Pricing editor
  const [editedPrices, setEditedPrices] = useState({}); // plan id -> in-progress edited value (string, while typing)
  const [savingPlan, setSavingPlan] = useState({}); // plan id -> true while a save is in flight
  const [discountMap, setDiscountMap] = useState({}); // `${module}_${tier}` -> { h: 6-month %, y: 12-month % }
  const [settings, setSettings] = useState(null);       // billing_settings row (seller details + GST switch)
  const [settingsDraft, setSettingsDraft] = useState({});
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingPeriod, setSavingPeriod] = useState({}); // client id -> true while saving
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('overview');
  const [generating, setGenerating] = useState(false);
  const [sendingReminder, setSendingReminder] = useState({});
  // Which payment mode is currently selected for each not-yet-paid
  // invoice — required before "Mark paid" is enabled, same pattern as
  // CTS's "must choose a verification method before approving."
  const [paymentMode, setPaymentMode] = useState({});

  useEffect(() => { loadData(); }, []);

  // A client may have paid online and then closed the page before it finished.
  // For every unpaid invoice that has a payment order on record, ask the server to
  // check with Razorpay and record the payment if it really went through.
  useEffect(() => {
    if (loading) return;
    const unpaid = invoices.filter((i) => i.status !== 'paid').map((i) => i.id);
    if (unpaid.length === 0) return;
    let cancelled = false;
    (async () => {
      const { data: orders } = await supabase.from('invoice_payment_orders')
        .select('invoice_id').in('invoice_id', unpaid);
      const ids = [...new Set((orders || []).map((o) => o.invoice_id))];
      let recovered = false;
      for (const invoiceId of ids) {
        if (cancelled) return;
        const { data } = await supabase.functions.invoke('razorpay-verify-payment', {
          body: { purpose: 'subscription_invoice', invoiceId, reconcile: true },
        });
        if (data?.verified) recovered = true;
      }
      if (recovered && !cancelled) loadData();
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  // apps.app_type calls CTS "grievance", but pricing_plans calls it
  // "cts" — without this translation every CTS client was priced at 0.
  function getModule(client) {
    const t = client.app_type || client.apps?.app_type;
    return t === 'grievance' ? 'cts' : t;
  }
  function getTier(client) {
    return client.tier || client.apps?.subscription_tier || (getModule(client) === 'cts' ? 'free' : 'basic');
  }
  function getPrice(client) {
    return pricingMap[`${getModule(client)}_${getTier(client)}`] ?? 0;
  }
  // How many months one invoice covers for this client: 1, 6 or 12.
  function getMonths(client) {
    const m = Number(client.billing_period_months);
    return m === 6 || m === 12 ? m : 1;
  }
  // Everything an invoice needs, worked out in one place:
  // plan price x months, less the advance-payment discount, plus GST if it is switched on.
  // "total" is what the client pays (this is what goes into client_invoices.amount).
  function getCharge(client) {
    const list = getPrice(client);
    const months = getMonths(client);
    const d = discountMap[`${getModule(client)}_${getTier(client)}`] || { h: 0, y: 0 };
    const discount = months === 6 ? d.h : months === 12 ? d.y : 0;
    const base = Math.round(list * months * (1 - discount / 100));
    const gstRate = settings?.gst_enabled ? Number(settings.gst_rate) : 0;
    const gst = Math.round(base * gstRate) / 100;
    return { list, months, discount, base, gstRate, gst, total: Number((base + gst).toFixed(2)) };
  }

  async function loadData() {
    setLoading(true);
    // FIXED: was pointed at billing_invoices_platform, a table that
    // does not exist — every read/write here has silently failed
    // since this screen was written. client_invoices is the real,
    // correct table (confirmed via a direct schema check).
    const [clientsRes, invoicesRes, pricingRes, settingsRes] = await Promise.allSettled([
      supabase.from('crm_clients').select('*, apps(subscription_tier, app_type)')
        .in('status', ['active', 'trial']).order('org_name'),
      supabase.from('client_invoices').select('*, crm_clients(org_name, phone)')
        .order('due_date', { ascending: false }).limit(100),
      // select('*') on purpose: if the discount columns are not there yet the
      // prices still load (the discount simply counts as 0) instead of everything failing.
      supabase.from('pricing_plans').select('*').order('module').order('display_order'),
      supabase.from('billing_settings').select('*').eq('id', 1).maybeSingle(),
    ]);
    setClients(clientsRes.status === 'fulfilled' ? (clientsRes.value.data || []) : []);
    setInvoices(invoicesRes.status === 'fulfilled' ? (invoicesRes.value.data || []) : []);
    const priceRows = pricingRes.status === 'fulfilled' ? (pricingRes.value.data || []) : [];
    const map = {};
    priceRows.forEach((r) => { map[`${r.module}_${r.tier}`] = Number(r.price); });
    setPricingMap(map);
    setPricingPlans(priceRows);
    const dmap = {};
    priceRows.forEach((r) => { dmap[`${r.module}_${r.tier}`] = { h: Number(r.discount_6m_pct || 0), y: Number(r.discount_12m_pct || 0) }; });
    setDiscountMap(dmap);
    const settingsRow = settingsRes.status === 'fulfilled' ? (settingsRes.value.data || null) : null;
    setSettings(settingsRow);
    setSettingsDraft(settingsRow || {});
    setLoading(false);
  }

  async function savePlanPrice(plan) {
    const raw = editedPrices[plan.id];
    const newPrice = Number(raw);
    if (raw === undefined || raw === '' || Number.isNaN(newPrice) || newPrice < 0) {
      alert('Enter a valid, non-negative price before saving.');
      return;
    }
    setSavingPlan((s) => ({ ...s, [plan.id]: true }));
    const { error } = await supabase.from('pricing_plans')
      .update({ price: newPrice, updated_at: new Date().toISOString() })
      .eq('id', plan.id);
    setSavingPlan((s) => ({ ...s, [plan.id]: false }));
    if (error) {
      console.error('Updating plan price failed:', error);
      alert(`Failed to update price: ${error.message || 'please try again.'}`);
      return;
    }
    // Update both local copies so every part of this screen — MRR,
    // client rates, this editor itself — reflects the new price
    // immediately, without needing a full reload.
    setPricingPlans((prev) => prev.map((p) => p.id === plan.id ? { ...p, price: newPrice } : p));
    setPricingMap((prev) => ({ ...prev, [`${plan.module}_${plan.tier}`]: newPrice }));
    setEditedPrices((prev) => { const next = { ...prev }; delete next[plan.id]; return next; });
  }

  // Month number counted from year 0, so "2026-10" can be compared and added to.
  function monthIndex(ym) {
    const [y, m] = String(ym).split('-').map(Number);
    return y * 12 + (m - 1);
  }

  async function generateMonthlyInvoices() {
    setGenerating(true);
    const todayIst = istToday();
    const month = todayIst.slice(0, 7);
    const dueDate = addDaysTo(todayIst, 15);
    let created = 0;
    let skipped = 0;

    const activeClients = clients.filter((c) => c.status === 'active');

    // A client is skipped if ANY existing invoice already covers this month:
    // a monthly invoice for this month, or a 6/12-month invoice that started
    // earlier and has not run out yet.
    const { data: existing } = await supabase
      .from('client_invoices')
      .select('client_id, month, period_months')
      .in('client_id', activeClients.map((c) => c.id));
    const nowIdx = monthIndex(month);
    const covered = new Set(
      (existing || [])
        .filter((r) => r.month && monthIndex(r.month) <= nowIdx && nowIdx < monthIndex(r.month) + (r.period_months || 1))
        .map((r) => r.client_id)
    );

    for (const client of activeClients) {
      if (covered.has(client.id)) { skipped++; continue; }
      const tier = getTier(client);
      const charge = getCharge(client);
      const { error } = await supabase.from('client_invoices').insert({
        client_id:     client.id,
        month:         month,
        amount:        charge.total,   // what the client pays, GST included
        base_amount:   charge.base,    // before GST
        gst_rate:      charge.gstRate,
        gst_amount:    charge.gst,
        period_months: charge.months,
        tier:          tier,
        due_date:      dueDate,
        status:        'pending',
        // Built from the client's own id, so it is unique per client
        // per month (a random 4-digit number could repeat).
        invoice_no:   `MPOW/${month.replace('-', '/')}/${String(client.id).replace(/-/g, '').slice(0, 6).toUpperCase()}`,
      });
      // A unique-violation here (Postgres code 23505) means the
      // database constraint itself caught a duplicate the check above
      // missed — e.g. two rapid clicks racing each other. Counted the
      // same as a planned skip, not an error.
      if (!error) created++;
      else if (error.code === '23505') skipped++;
    }

    alert(`Generated ${created} new invoice${created !== 1 ? 's' : ''} for ${month}.${skipped > 0 ? ` Skipped ${skipped} (already covered by an existing invoice).` : ''}`);
    setGenerating(false);
    loadData();
  }

  // Save how often a client pays: every month, 6 months or 12 months.
  async function savePeriod(client, months) {
    setSavingPeriod((s) => ({ ...s, [client.id]: true }));
    const { error } = await supabase.from('crm_clients').update({ billing_period_months: months }).eq('id', client.id);
    setSavingPeriod((s) => ({ ...s, [client.id]: false }));
    if (error) {
      console.error('Saving billing period failed:', error);
      alert(`Could not save the billing period: ${error.message || 'please try again.'}`);
      return;
    }
    setClients((prev) => prev.map((c) => c.id === client.id ? { ...c, billing_period_months: months } : c));
  }

  async function saveSettings() {
    const d = settingsDraft;
    const gstin = (d.seller_gstin || '').trim().toUpperCase();
    const rate = Number(d.gst_rate);
    if (Number.isNaN(rate) || rate < 0 || rate > 100) { alert('The GST rate must be between 0 and 100.'); return; }
    if (d.gst_enabled) {
      if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(gstin)) { alert('Enter a valid 15-character GSTIN before turning GST on.'); return; }
      if (!(d.seller_name || '').trim() || !(d.seller_address || '').trim()) { alert('Enter the company name and address before turning GST on.'); return; }
    }
    if (d.gst_enabled && !settings?.gst_enabled &&
        !window.confirm('Turning GST on adds GST to every invoice generated from now on. Invoices already created do not change. Continue?')) return;
    setSavingSettings(true);
    const { error } = await supabase.from('billing_settings').update({
      seller_name:    (d.seller_name || '').trim() || null,
      seller_gstin:   gstin || null,
      seller_address: (d.seller_address || '').trim() || null,
      seller_state:   (d.seller_state || '').trim() || null,
      sac_code:       (d.sac_code || '').trim() || null,
      gst_enabled:    !!d.gst_enabled,
      gst_rate:       rate,
      updated_at:     new Date().toISOString(),
    }).eq('id', 1);
    setSavingSettings(false);
    if (error) {
      console.error('Saving billing settings failed:', error);
      alert(`Could not save the settings: ${error.message || 'please try again.'}`);
      return;
    }
    await loadData();
  }

  async function markPaid(invoiceId) {
    const mode = paymentMode[invoiceId];
    if (!mode) return;
    // FIXED: was writing paid_at (a timestamp column that doesn't
    // exist on client_invoices) — the real column is paid_date, and
    // is a plain date, not a full timestamp. Also now records HOW the
    // client actually paid (payment_mode existed on the table but was
    // never being set by anything).
    const today = istToday();
    // Previously unchecked — the invoice showed as paid in the UI even
    // if this write failed, meaning your own revenue records could
    // silently diverge from what's actually in the database.
    const { error } = await supabase.from('client_invoices')
      .update({ status: 'paid', paid_date: today, payment_mode: mode })
      .eq('id', invoiceId);
    if (error) {
      console.error('Marking invoice paid failed:', error);
      alert(`Failed to mark invoice as paid: ${error.message || 'please try again.'}`);
      return;
    }
    setInvoices((prev) => prev.map((inv) => inv.id === invoiceId ? { ...inv, status: 'paid', paid_date: today, payment_mode: mode } : inv));
  }

  async function sendReminder(invoice) {
    setSendingReminder((r) => ({ ...r, [invoice.id]: true }));
    // FIXED: previously only checked whether the function call itself
    // errored — but send-whatsapp always returns HTTP 200, even when
    // it silently skips sending because no approved template exists
    // for this type. The only way to know if a message really went
    // out is to check data.sent (a count) in the response body itself.
    const { data, error } = await supabase.functions.invoke('send-whatsapp', {
      body: {
        type:     'billing_reminder',
        clientId: invoice.client_id,
        amount:   invoice.amount,
        dueDate:  invoice.due_date,
        invoiceNo: invoice.invoice_no,
      },
    });

    const actuallySent = !error && data?.sent > 0;
    if (actuallySent) {
      const newCount = (invoice.reminder_count || 0) + 1;
      const sentAt = new Date().toISOString();
      const { error: countErr } = await supabase.from('client_invoices')
        .update({ reminder_count: newCount, last_reminder_sent_at: sentAt }).eq('id', invoice.id);
      if (countErr) console.error('Reminder count update failed (message was still sent):', countErr);
      setInvoices((prev) => prev.map((inv) => inv.id === invoice.id ? { ...inv, reminder_count: newCount, last_reminder_sent_at: sentAt } : inv));
    } else {
      const reason = data?.skipped
        ? 'No approved WhatsApp template exists for billing reminders yet.'
        : (error?.message || 'The message failed to send.');
      alert(`Reminder NOT sent to ${invoice.crm_clients?.org_name || 'this client'}. ${reason}`);
    }

    setSendingReminder((r) => ({ ...r, [invoice.id]: false }));
  }

  const stats = useMemo(() => {
    const currentMonth = istToday().slice(0, 7);
    // Monthly equivalent of what each active client really pays (advance
    // discounts included, GST excluded — GST is not your income).
    const mrr         = clients.filter((c) => c.status === 'active').reduce((sum, c) => {
      const ch = getCharge(c);
      return sum + ch.base / ch.months;
    }, 0);
    // "This month" means paid_date actually falls in the current
    // month — previously this summed every paid invoice ever, however
    // long ago, which was wrong regardless of what the label said.
    const collected   = invoices
      .filter((i) => i.status === 'paid' && i.paid_date?.slice(0, 7) === currentMonth)
      .reduce((s, i) => s + Number(i.amount), 0);
    const pending     = invoices.filter((i) => i.status === 'pending').reduce((s, i) => s + Number(i.amount), 0);
    const todayIst    = istToday();
    const overdue     = invoices.filter((i) => i.status === 'overdue' || (i.status === 'pending' && i.due_date < todayIst)).length;
    return { mrr, collected, pending, overdue };
  }, [clients, invoices, pricingMap, discountMap, settings]);

  const pendingInvoices = invoices.filter((i) => ['pending', 'overdue'].includes(i.status));

  return (
    <div style={S.page}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>

      <nav style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 20px', background: '#111113', borderBottom: '1px solid rgba(255,255,255,0.06)', position: 'sticky', top: 0, zIndex: 50 }}>
        <div>
          <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#fff' }}>Billing Tracker</p>
          <p style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>Platform subscription billing</p>
        </div>
        <button onClick={generateMonthlyInvoices} disabled={generating}
          style={{ padding: '7px 14px', border: 'none', borderRadius: 20, background: generating ? 'rgba(255,255,255,0.08)' : '#E8A020', color: '#111113', cursor: generating ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'inherit' }}>
          {generating ? 'Generating...' : '+ Generate this month'}
        </button>
      </nav>

      <div style={S.inner}>

        {/* Stats */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 8, marginBottom: 20 }}>
          {[
            { value: `₹${Math.round(stats.mrr).toLocaleString('en-IN')}`, label: 'MRR',       color: '#6AAA90' },
            { value: `₹${stats.collected.toLocaleString('en-IN')}`, label: 'Collected this month', color: '#6AAA90' },
            { value: `₹${stats.pending.toLocaleString('en-IN')}`, label: 'Pending', color: '#E8A020', alert: stats.pending > 0 },
            { value: stats.overdue, label: 'Overdue', color: '#E05A5A', alert: stats.overdue > 0 },
          ].map((s) => (
            <div key={s.label} style={{ ...S.stat, border: `1px solid ${s.alert ? 'rgba(224,90,90,0.2)' : 'rgba(255,255,255,0.05)'}` }}>
              <p style={{ fontSize: s.label === 'MRR' || s.label.includes('₹') ? 13 : 22, fontWeight: 700, margin: 0, color: s.alert ? '#E05A5A' : s.color }}>{s.value}</p>
              <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', margin: '3px 0 0' }}>{s.label}</p>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
          {[
            { k: 'overview', l: 'Client rates' },
            { k: 'invoices', l: `Pending (${pendingInvoices.length})` },
            { k: 'all',      l: `All invoices (${invoices.length})` },
            { k: 'pricing',  l: 'Manage Pricing' },
            { k: 'settings', l: 'Billing settings' },
          ].map((t) => (
            <button key={t.k} onClick={() => setTab(t.k)}
              style={{ padding: '8px 16px', fontSize: 13, borderRadius: 20, cursor: 'pointer', border: tab === t.k ? 'none' : '1px solid rgba(255,255,255,0.1)', background: tab === t.k ? '#E8A020' : 'transparent', color: tab === t.k ? '#111113' : 'rgba(255,255,255,0.5)', fontFamily: 'inherit', fontWeight: tab === t.k ? 600 : 400 }}>
              {t.l}
            </button>
          ))}
        </div>

        {loading ? (
          <p style={{ color: 'rgba(255,255,255,0.6)', fontSize: 13, textAlign: 'center', marginTop: 40 }}>Loading...</p>
        ) : (
          <>
            {/* Client rates */}
            {tab === 'overview' && (
              <div style={S.card}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px 110px 90px', gap: 8, marginBottom: 8, padding: '0 0 8px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                  {['Client', 'Tier', 'Pays every', 'Invoice'].map((h) => (
                    <p key={h} style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.6)', letterSpacing: 1 }}>{h}</p>
                  ))}
                </div>
                {clients.map((client) => {
                  const tier   = getTier(client);
                  const charge = getCharge(client);
                  // Extended to cover every real tier name across all three
                  // modules — the old list ('basic'/'standard'/'advanced'/
                  // 'specialised') didn't include 'enterprise' (School/
                  // Hospital's real top tier) or any of CTS's tier names at
                  // all, so their color would have silently fallen through
                  // to the '#fff' default below.
                  const TIER_COLORS = {
                    basic: '#6AAA90', standard: '#5A9ADF', advanced: '#9A8AE0', enterprise: '#E8A020',
                    free: '#6AAA90', starter: '#5A9ADF', active: '#5A9ADF', pro: '#9A8AE0', unlimited: '#E8A020',
                  };
                  return (
                    <div key={client.id} style={{ display: 'grid', gridTemplateColumns: '1fr 80px 110px 90px', gap: 8, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.04)', alignItems: 'center' }}>
                      <div>
                        <p style={{ margin: 0, fontSize: 13, color: '#fff' }}>{client.org_name}</p>
                        <p style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>{client.district || '—'}</p>
                      </div>
                      <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 12, background: `${TIER_COLORS[tier]}15`, color: TIER_COLORS[tier] || '#fff', fontWeight: 500 }}>{tier}</span>
                      <select id={`billing-period-${client.id}`} name={`billing-period-${client.id}`} aria-label="Billing period"
                        value={charge.months} disabled={!!savingPeriod[client.id]}
                        onChange={(e) => savePeriod(client, Number(e.target.value))}
                        style={{ padding: '6px 8px', fontSize: 12, borderRadius: 7, border: '1px solid rgba(255,255,255,0.15)', background: '#111113', color: '#fff', fontFamily: 'inherit' }}>
                        <option value={1}>1 month</option>
                        <option value={6}>6 months</option>
                        <option value={12}>12 months</option>
                      </select>
                      <div>
                        <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#6AAA90' }}>₹{charge.total.toLocaleString('en-IN')}</p>
                        <p style={{ margin: 0, fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>
                          {charge.discount > 0 ? `${charge.discount}% off` : ''}{charge.gst > 0 ? `${charge.discount > 0 ? ' · ' : ''}+GST` : ''}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pending invoices */}
            {(tab === 'invoices' || tab === 'all') && (
              (tab === 'invoices' ? pendingInvoices : invoices).map((inv) => {
                const statusCfg = PAYMENT_STATUS[inv.status] || PAYMENT_STATUS.pending;
                const isOverdue = inv.status === 'pending' && inv.due_date < istToday();
                const displayStatus = isOverdue ? 'overdue' : inv.status;
                const dispCfg = PAYMENT_STATUS[displayStatus] || statusCfg;

                return (
                  <div key={inv.id} style={S.card}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                      <div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                          <span style={{ fontSize: 12, fontFamily: 'monospace', color: '#E8A020' }}>{inv.invoice_no}</span>
                          <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 12, background: dispCfg.bg, color: dispCfg.color, fontWeight: 500 }}>{dispCfg.label}</span>
                        </div>
                        <p style={{ margin: 0, fontSize: 14, fontWeight: 500, color: '#fff' }}>{inv.crm_clients?.org_name || '—'}</p>
                        <p style={{ margin: '3px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>
                          Due: {inv.due_date}
                          {inv.month ? ` · Month: ${inv.month}` : ''}
                          {inv.period_months > 1 ? ` · covers ${inv.period_months} months` : ''}
                        </p>
                        {Number(inv.gst_amount) > 0 && (
                          <p style={{ margin: '3px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>
                            Plan ₹{Number(inv.base_amount).toLocaleString('en-IN')} + GST {Number(inv.gst_rate)}% ₹{Number(inv.gst_amount).toLocaleString('en-IN')}
                          </p>
                        )}
                      </div>
                      <p style={{ margin: 0, fontSize: 18, fontWeight: 700, color: inv.status === 'paid' ? '#6AAA90' : '#fff' }}>
                        ₹{Number(inv.amount).toLocaleString('en-IN')}
                      </p>
                    </div>

                    {inv.status !== 'paid' && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <select id={`billing-payment-mode-${inv.id}`} name={`billing-payment-mode-${inv.id}`} aria-label="Payment mode" value={paymentMode[inv.id] || ''} onChange={(e) => setPaymentMode((m) => ({ ...m, [inv.id]: e.target.value }))}
                          style={{ padding: '8px 10px', fontSize: 12, borderRadius: 7, border: '1px solid rgba(255,255,255,0.15)', background: '#111113', color: paymentMode[inv.id] ? '#fff' : 'rgba(255,255,255,0.4)', fontFamily: 'inherit' }}>
                          <option value="">Payment mode...</option>
                          <option value="UPI">UPI</option>
                          <option value="Bank Transfer">Bank Transfer</option>
                          <option value="Cash">Cash</option>
                          <option value="Cheque">Cheque</option>
                        </select>
                        <button onClick={() => markPaid(inv.id)} disabled={!paymentMode[inv.id]}
                          style={{ flex: 1, padding: '8px 0', background: paymentMode[inv.id] ? '#6AAA90' : 'rgba(255,255,255,0.06)', color: paymentMode[inv.id] ? '#111113' : 'rgba(255,255,255,0.3)', border: 'none', borderRadius: 7, cursor: paymentMode[inv.id] ? 'pointer' : 'not-allowed', fontSize: 12, fontWeight: 600, fontFamily: 'inherit' }}>
                          ✓ Mark paid
                        </button>
                        <button onClick={() => sendReminder(inv)} disabled={sendingReminder[inv.id]}
                          style={{ flex: 1, padding: '8px 0', background: 'rgba(37,211,102,0.08)', color: '#25D366', border: '1px solid rgba(37,211,102,0.25)', borderRadius: 7, cursor: sendingReminder[inv.id] ? 'not-allowed' : 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
                          {sendingReminder[inv.id] ? 'Sending…' : '📱 Remind'}
                        </button>
                      </div>
                    )}

                    {/* Verified online payment via Razorpay. Unlike the
                        counter QR used in School/Hospital billing, this
                        payment IS confirmed server-side — so on success
                        the invoice marks itself paid automatically,
                        rather than relying on someone reconciling a
                        bank statement by hand. "Mark paid" above stays
                        for clients who pay by transfer/cheque/cash. */}
                    {inv.status !== 'paid' && (
                      <div style={{ marginTop: 10 }}>
                        <PayButton
                          amount={Number(inv.amount)}
                          label={`💳 Pay online — ₹${Number(inv.amount).toLocaleString('en-IN')}`}
                          purpose="subscription_invoice"
                          clientId={inv.client_id}
                          invoiceId={inv.id}
                          customerName={inv.crm_clients?.org_name}
                          customerPhone={inv.crm_clients?.phone}
                          description={`MPower subscription — ${inv.month || 'invoice'}`}
                          onSuccess={() => {
                            // The server has already confirmed the payment with
                            // Razorpay and marked this invoice paid. Reload so the
                            // screen shows what the database really says.
                            loadData();
                          }}
                          style={{ padding: '10px 16px', fontSize: 13 }}
                        />
                      </div>
                    )}

                    {inv.status === 'paid' && inv.paid_date && (
                      <p style={{ margin: 0, fontSize: 12, color: '#6AAA90' }}>
                        ✓ Paid{inv.payment_mode ? ` via ${inv.payment_mode}` : ''} on {new Date(inv.paid_date).toLocaleDateString('en-IN')}
                      </p>
                    )}
                  </div>
                );
              })
            )}

            {/* Manage Pricing — the actual fix for the 3-way price
                conflict. Editing here changes the one table both
                Pricing.jsx (what customers see) and this screen's own
                MRR/invoice calculations read from — there is no other
                copy of these numbers left anywhere. */}
            {tab === 'pricing' && (
              <div>
                {['school', 'hospital', 'cts'].map((moduleKey) => {
                  const modulePlans = pricingPlans.filter((p) => p.module === moduleKey);
                  if (modulePlans.length === 0) return null;
                  return (
                    <div key={moduleKey} style={{ marginBottom: 20 }}>
                      <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', letterSpacing: 1, textTransform: 'uppercase', margin: '0 0 8px' }}>
                        {moduleKey === 'cts' ? 'CTS' : moduleKey}
                      </p>
                      <div style={S.card}>
                        {modulePlans.map((plan, i) => {
                          const hasEdit = editedPrices[plan.id] !== undefined;
                          const displayValue = hasEdit ? editedPrices[plan.id] : String(plan.price);
                          return (
                            <div key={plan.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: i < modulePlans.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none' }}>
                              <p style={{ flex: 1, margin: 0, fontSize: 13, color: '#fff' }}>{plan.name}</p>
                              <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>₹</span>
                              <input
                                id={`pricing-${plan.id}`} name={`pricing-${plan.id}`}
                                type="number" min="0" value={displayValue}
                                onChange={(e) => setEditedPrices((prev) => ({ ...prev, [plan.id]: e.target.value }))}
                                style={{ width: 90, padding: '7px 10px', background: '#111113', border: `1px solid ${hasEdit ? 'rgba(232,160,32,0.4)' : 'rgba(255,255,255,0.1)'}`, borderRadius: 7, color: '#fff', fontSize: 13, fontFamily: 'inherit' }}
                              />
                              <button
                                onClick={() => savePlanPrice(plan)}
                                disabled={!hasEdit || savingPlan[plan.id]}
                                style={{ padding: '7px 14px', border: 'none', borderRadius: 7, background: hasEdit ? '#6AAA90' : 'rgba(255,255,255,0.06)', color: hasEdit ? '#111113' : 'rgba(255,255,255,0.3)', cursor: hasEdit ? 'pointer' : 'not-allowed', fontSize: 12, fontWeight: 600, fontFamily: 'inherit' }}
                              >
                                {savingPlan[plan.id] ? 'Saving...' : 'Save'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
                {pricingPlans.length === 0 && (
                  <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', textAlign: 'center', padding: '20px 0' }}>No pricing plans found.</p>
                )}
              </div>
            )}

            {/* Billing settings — seller details and the GST switch.
                GST stays OFF until it is switched on here, so saving
                nothing changes what anyone is invoiced. */}
            {tab === 'settings' && (
              <div style={S.card}>
                <p style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 600, color: '#fff' }}>Seller details and GST</p>
                <p style={{ margin: '0 0 14px', fontSize: 12, color: 'rgba(255,255,255,0.55)', lineHeight: 1.6 }}>
                  These appear on invoices. When the new company starts, change the details here — nothing else needs editing.
                </p>
                {[
                  ['seller_name', 'Company / proprietor name'],
                  ['seller_gstin', 'GSTIN (15 characters)'],
                  ['seller_address', 'Registered address'],
                  ['seller_state', 'State'],
                  ['sac_code', 'SAC code (ask your CA)'],
                ].map(([key, label]) => (
                  <div key={key} style={{ marginBottom: 10 }}>
                    <label htmlFor={`billing-setting-${key}`} style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.6)', marginBottom: 4 }}>{label}</label>
                    <input id={`billing-setting-${key}`} name={`billing-setting-${key}`}
                      value={settingsDraft[key] || ''}
                      onChange={(e) => setSettingsDraft((d) => ({ ...d, [key]: e.target.value }))}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px', background: '#111113', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, color: '#fff', fontSize: 13, fontFamily: 'inherit' }} />
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 14, alignItems: 'center', margin: '14px 0', flexWrap: 'wrap' }}>
                  <label htmlFor="billing-setting-gst-enabled" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#fff', cursor: 'pointer' }}>
                    <input id="billing-setting-gst-enabled" name="billing-setting-gst-enabled" type="checkbox"
                      checked={!!settingsDraft.gst_enabled}
                      onChange={(e) => setSettingsDraft((d) => ({ ...d, gst_enabled: e.target.checked }))} />
                    Add GST to new invoices
                  </label>
                  <label htmlFor="billing-setting-gst-rate" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#fff' }}>
                    GST rate %
                    <input id="billing-setting-gst-rate" name="billing-setting-gst-rate" type="number" min="0" max="100"
                      value={settingsDraft.gst_rate ?? 18}
                      onChange={(e) => setSettingsDraft((d) => ({ ...d, gst_rate: e.target.value }))}
                      style={{ width: 70, padding: '7px 10px', background: '#111113', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 7, color: '#fff', fontSize: 13, fontFamily: 'inherit' }} />
                  </label>
                </div>
                {!settings && (
                  <p style={{ margin: '0 0 12px', fontSize: 12, color: '#E8A020' }}>
                    The billing settings table was not found. Run fix_gst_and_advance_billing.sql first.
                  </p>
                )}
                <button onClick={saveSettings} disabled={savingSettings || !settings}
                  style={{ padding: '10px 20px', border: 'none', borderRadius: 8, background: settings ? '#6AAA90' : 'rgba(255,255,255,0.06)', color: settings ? '#111113' : 'rgba(255,255,255,0.3)', cursor: settings ? 'pointer' : 'not-allowed', fontSize: 13, fontWeight: 600, fontFamily: 'inherit' }}>
                  {savingSettings ? 'Saving...' : 'Save settings'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <ControlPanelNav />
      <BugReporter screenName="billing_tracker" />
    </div>
  );
}