// school/FeeCollection.jsx — FINAL
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { useTenant } from '../context/TenantContext';
import { sanitize, validators } from '../shared/useFormValidation';
import SchoolNav from '../shared/SchoolNav';
import BugReporter from '../shared/BugReporter';
import UpiQrCode from '../shared/UpiQrCode';

const PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'DD', 'Cheque', 'Online'];

function currency(n) {
  return `₹${Number(n || 0).toLocaleString('en-IN')}`;
}

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff', paddingBottom: 100 },
  inner: { maxWidth: 640, margin: '0 auto', padding: '24px 20px' },
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 18, marginBottom: 12 },
  input: (err) => ({ width: '100%', padding: '10px 14px', background: '#111113', border: `1px solid ${err ? '#E05A5A' : 'rgba(255,255,255,0.1)'}`, borderRadius: 8, fontSize: 14, color: '#fff', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' }),
  select: { width: '100%', padding: '10px 14px', background: '#111113', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, fontSize: 14, color: '#fff', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit', cursor: 'pointer' },
  label: { fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 8, display: 'block' },
  fieldErr: { fontSize: 11, color: '#E05A5A', marginTop: 4 },
};

export default function FeeCollection() {
  const { tenant } = useTenant();
  // Only the principal can give a discount at the counter. The database enforces
  // the same rule; this just keeps the box off the screen for everyone else.
  const isPrincipal = tenant?.role === 'principal';
  const searchSeq = useRef(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching]   = useState(false);
  const [student, setStudent]       = useState(null);
  const [dues, setDues]             = useState([]);
  const [duesError, setDuesError]   = useState('');
  const [loading, setLoading]       = useState(false);
  const [selectedDueIds, setSelectedDueIds] = useState([]);
  const [customAmount, setCustomAmount]     = useState({});
  const [amountErrors, setAmountErrors]     = useState({});
  const [discountPct, setDiscountPct]       = useState('');
  const [discountError, setDiscountError]   = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [paymentMode, setPaymentMode]       = useState('Cash');
  // upi_id is branch-level business data, not part of TenantContext,
  // so it's fetched here on mount. Same approach as HospitalBilling.
  const [branchUpiId, setBranchUpiId]       = useState('');
  const [transactionId, setTransactionId]   = useState('');
  const [txnError, setTxnError]             = useState('');
  const [saving, setSaving]                 = useState(false);
  const [receipt, setReceipt]               = useState(null);
  const [submitError, setSubmitError]       = useState('');
  // Was a real, working remote-payment page (PayFee.jsx, genuine
  // Razorpay checkout, server-verified) that nothing in this screen
  // ever actually created or sent a link to — same bug shape as the
  // missing routes found elsewhere this session: a real feature with
  // no path leading to it.
  const [sendingLink, setSendingLink] = useState(false);
  const [linkSent, setLinkSent]       = useState(false);

  useEffect(() => {
    if (!tenant?.branchId) return;
    supabase.from('branches').select('upi_id').eq('id', tenant.branchId).maybeSingle()
      .then(({ data, error }) => {
        if (error) { console.error('Loading branch UPI ID failed:', error); return; }
        setBranchUpiId(data?.upi_id || '');
      });
  }, [tenant?.branchId]);

  async function searchStudents(q) {
    setSearchQuery(q);
    // Commas, brackets, quotes and wildcard characters mean something inside the
    // search filter, so a stray one in the typed text could break or change the
    // search. They are taken out before the text is used.
    const safe = q.replace(/[,()"\\%*]/g, ' ').replace(/\s+/g, ' ').trim();
    if (safe.length < 2) {
      searchSeq.current += 1;
      setSearchResults([]);
      setSearching(false);
      return;
    }
    const mySeq = ++searchSeq.current;
    setSearching(true);
    const { data, error } = await supabase
      .from('students')
      .select('id, full_name, sid, parent_phone, class_id')
      .eq('app_id', tenant.appId)
      .eq('status', 'active')
      .or(`full_name.ilike.%${safe}%,sid.ilike.%${safe}%,parent_phone.ilike.%${safe}%`)
      .limit(8);
    // A newer search has started since this one — its answer is the one to show.
    if (mySeq !== searchSeq.current) return;
    if (error) console.error('Student search failed:', error);
    setSearchResults(data || []);
    setSearching(false);
  }

  async function selectStudent(s) {
    setStudent(s);
    setSearchResults([]);
    setSearchQuery('');
    setLoading(true);
    setDuesError('');
    const { data: duesData, error: duesErr } = await supabase
      .from('fee_dues')
      .select('*, fee_payments(amount)')
      .eq('student_id', s.id)
      .order('due_date');
    // A failed read must not look like "no fees": say so, instead of showing an empty list.
    if (duesErr) { console.error('Loading fee dues failed:', duesErr); setDuesError(duesErr.message || 'Could not load this student\'s fees.'); }
    setDues(duesData || []);
    setLoading(false);
  }

  function balanceFor(due) {
    const paid = (due.fee_payments || []).reduce((s, p) => s + Number(p.amount), 0);
    return Math.max(0, Number(due.amount_due) - paid);
  }

  function toggleDue(dueId) {
    setSelectedDueIds((prev) =>
      prev.includes(dueId) ? prev.filter((id) => id !== dueId) : [...prev, dueId]
    );
  }

  function updateCustomAmount(dueId, value) {
    const sanitized = sanitize.amount(value);
    setCustomAmount((prev) => ({ ...prev, [dueId]: sanitized }));

    // Validate against balance
    const due     = dues.find((d) => d.id === dueId);
    const balance = due ? balanceFor(due) : 0;
    const entered = Number(sanitized);

    if (entered < 0) {
      setAmountErrors((prev) => ({ ...prev, [dueId]: 'Amount cannot be negative' }));
    } else if (Math.abs(entered * 100 - Math.round(entered * 100)) > 1e-6) {
      setAmountErrors((prev) => ({ ...prev, [dueId]: 'Use at most 2 decimal places' }));
    } else if (entered > balance) {
      setAmountErrors((prev) => ({ ...prev, [dueId]: `Cannot exceed balance of ${currency(balance)}` }));
    } else if (entered === 0) {
      setAmountErrors((prev) => ({ ...prev, [dueId]: 'Amount must be greater than zero' }));
    } else {
      setAmountErrors((prev) => ({ ...prev, [dueId]: null }));
    }
  }

  function updateDiscount(value) {
    const sanitized = sanitize.percentage(value);
    setDiscountPct(sanitized);
    const num = Number(sanitized);
    if (num < 0 || num >= 100) {
      setDiscountError('Discount must be 0 or more and less than 100');
    } else {
      setDiscountError('');
    }
  }

  // One entry per selected fee. Money is worked out in paise (whole numbers) so the
  // discount and the payment always add up exactly to the amount being settled.
  const discountPctNum = Number(discountPct || 0);
  const lines = useMemo(() => {
    return selectedDueIds.map((dueId) => {
      const due     = dues.find((d) => d.id === dueId);
      const balance = due ? balanceFor(due) : 0;
      const custom  = customAmount[dueId];
      const amount  = custom !== undefined ? Number(custom) : balance;
      const grossPaise = amount > 0 ? Math.round(amount * 100) : 0;
      const discPaise  = isPrincipal && discountPctNum > 0 && discountPctNum < 100
        ? Math.floor((grossPaise * discountPctNum) / 100 + 1e-9)
        : 0;
      return { dueId, due, grossPaise, discPaise, payPaise: grossPaise - discPaise };
    });
  }, [selectedDueIds, customAmount, dues, discountPctNum, isPrincipal]);

  const subtotal       = lines.reduce((s, l) => s + l.grossPaise, 0) / 100;
  const discountAmount = lines.reduce((s, l) => s + l.discPaise, 0) / 100;
  const totalToCollect = lines.reduce((s, l) => s + l.payPaise, 0) / 100;
  // A payment link always covers the full balance of the selected fees.
  const linkAmount = selectedDueIds.reduce((sum, dueId) => {
    const due = dues.find((d) => d.id === dueId);
    return sum + (due ? balanceFor(due) : 0);
  }, 0);

  async function sendPaymentLink() {
    if (selectedDueIds.length === 0) { setSubmitError('Select at least one fee first.'); return; }
    if (!student?.parent_phone) { setSubmitError('No WhatsApp number on file for this student.'); return; }
    setSubmitError('');
    setSendingLink(true);

    // The server makes the link: it works out the amount from the fees' balances,
    // checks they all belong to this one student and this school, and creates the
    // secret token. The amount is never taken from this screen.
    const { data: link, error: linkErr } = await supabase.rpc('create_fee_payment_link', {
      p_due_ids: selectedDueIds,
    });

    if (linkErr || !link?.link_token) {
      console.error('Creating payment link failed:', linkErr);
      setSubmitError(`Could not create payment link: ${linkErr?.message || 'please try again.'}`);
      setSendingLink(false);
      return;
    }

    const paymentUrl = `${window.location.origin}/pay/${link.link_token}`;
    const { error: waErr } = await supabase.functions.invoke('send-whatsapp', {
      body: {
        type: 'fee_payment_link',
        studentId: student.id,
        paymentUrl,
      },
    });

    setSendingLink(false);
    if (waErr) {
      console.error('Sending payment link via WhatsApp failed:', waErr);
      setSubmitError(`The payment link was created, but WhatsApp could not send it. Share this link with the parent yourself: ${paymentUrl}`);
      return;
    }
    setLinkSent(true);
    setTimeout(() => setLinkSent(false), 5000);
  }

  async function handleCollect() {
    setSubmitError('');

    if (selectedDueIds.length === 0) { setSubmitError('Select at least one fee to collect.'); return; }
    if (totalToCollect <= 0) { setSubmitError('Total amount must be greater than zero.'); return; }

    // Check all amount errors
    const hasAmountErrors = Object.values(amountErrors).some(Boolean);
    if (hasAmountErrors) { setSubmitError('Please fix the amount errors above.'); return; }
    if (discountError) { setSubmitError('Please fix the discount above.'); return; }
    if (discountAmount > 0 && !discountReason.trim()) { setSubmitError('Enter the reason for the discount.'); return; }

    // Real UPI reference numbers are a 12-16 digit core (NPCI
    // standard); bank UTRs for other transfer types run up to 22
    // alphanumeric characters; card references vary by processor.
    // Since this one field covers UPI, Card, and Online alike, this
    // checks for a plausible reference (at least 6 alphanumeric
    // characters, no spaces or symbols) rather than one mode's exact
    // format — catches obvious junk like "-", "na", or a stray space
    // without wrongly rejecting a legitimate Card or bank reference.
    if (['UPI', 'Card', 'Online'].includes(paymentMode)) {
      const trimmed = transactionId.trim();
      if (!trimmed) {
        setTxnError('Transaction ID / reference number is required for this payment mode.');
        return;
      }
      if (!/^[A-Za-z0-9]{6,}$/.test(trimmed)) {
        setTxnError('Enter the real reference number from the payment — at least 6 letters/digits, no spaces or symbols.');
        return;
      }
    }

    setSaving(true);

    // The server records everything in one step: it checks every balance, numbers
    // the receipt, applies the discount (principal only) and saves the payments.
    // If anything is wrong, nothing at all is saved.
    const payLines = lines
      .filter((l) => l.payPaise > 0)
      .map((l) => ({ due_id: l.dueId, amount: l.payPaise / 100 }));
    const discounts = lines
      .filter((l) => l.discPaise > 0)
      .map((l) => ({ due_id: l.dueId, amount: l.discPaise / 100, reason: discountReason.trim() }));

    const { data: result, error } = await supabase.rpc('collect_fee', {
      p_lines:     payLines,
      p_mode:      paymentMode,
      p_txn:       transactionId.trim() || null,
      p_discounts: discounts,
    });

    if (error || !result?.receipt_no) {
      console.error('Recording payment failed:', error);
      setSubmitError(error?.message || 'Failed to record payment. Please try again.');
      setSaving(false);
      return;
    }

    const receiptNo = result.receipt_no;

    // WhatsApp receipt — "sent" is shown only if it really was.
    let whatsappSent = false;
    if (student?.parent_phone) {
      const { error: waErr } = await supabase.functions.invoke('send-whatsapp', {
        body: { studentId: student.id, type: 'fee_receipt', receiptNo },
      });
      if (waErr) console.error('Sending WhatsApp receipt failed:', waErr);
      else whatsappSent = true;
    }

    setReceipt({
      receiptNo, amount: totalToCollect, student, paymentMode, transactionId: transactionId.trim() || null,
      date: new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }),
      orgName: tenant?.orgName || 'School',
      items: lines.map((l) => ({
        label: l.due?.fee_type || l.due?.category || 'Fee',
        amount: l.grossPaise / 100,
      })),
      subtotal, discountPct: discountAmount > 0 ? discountPctNum : 0, discountAmount,
      whatsappSent,
    });
    setSelectedDueIds([]);
    setCustomAmount({});
    setAmountErrors({});
    setDiscountPct('');
    setDiscountError('');
    setDiscountReason('');
    setTransactionId('');
    setSaving(false);

    // Reload dues
    selectStudent(student);
  }

  return (
    <div style={S.page}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');
        @media print {
          .no-print { display: none !important; }
          .print-only { display: block !important; }
          body { background: #fff !important; }
          @page { size: A4 portrait; margin: 15mm 18mm; }
        }
        .print-only { display: none; }
      `}</style>

      <div className="no-print">

      <div style={S.inner}>
        <div style={{ marginBottom: 24 }}>
          <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 4 }}>Fee Collection · ఫీజు వసూలు</p>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: '#fff', margin: 0 }}>Collect Fee</h1>
        </div>

        {/* Student search */}
        {!student ? (
          <div style={S.card}>
            <label htmlFor="fee-search-student" style={S.label}>Search student · విద్యార్థిని వెతకండి</label>
            <input
              id="fee-search-student" name="fee-search-student"
              value={searchQuery}
              onChange={(e) => searchStudents(e.target.value)}
              placeholder="Name, SID or parent phone..."
              style={S.input(false)}
              autoFocus
            />
            {searching && <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.3)', marginTop: 8 }}>Searching...</p>}
            {searchResults.length > 0 && (
              <div style={{ marginTop: 8, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, overflow: 'hidden' }}>
                {searchResults.map((s) => (
                  <div key={s.id} onClick={() => selectStudent(s)}
                    style={{ padding: '11px 14px', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)', background: '#111113' }}>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 500, color: '#fff' }}>{s.full_name}</p>
                    <p style={{ margin: '2px 0 0', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>{s.sid}{s.parent_phone ? ` · ${s.parent_phone}` : ''}</p>
                  </div>
                ))}
              </div>
            )}
            {searchQuery.length >= 2 && !searching && searchResults.length === 0 && (
              <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.3)', marginTop: 8 }}>No students found</p>
            )}
          </div>
        ) : (
          <>
            {/* Student card */}
            <div style={{ ...S.card, display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <p style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#fff' }}>{student.full_name}</p>
                <p style={{ margin: '3px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>{student.sid}{student.parent_phone ? ` · ${student.parent_phone}` : ''}</p>
              </div>
              <button onClick={() => { setStudent(null); setDues([]); setDuesError(''); setSelectedDueIds([]); setReceipt(null); }}
                style={{ padding: '6px 12px', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 6, background: 'transparent', cursor: 'pointer', fontSize: 12, color: 'rgba(255,255,255,0.5)', fontFamily: 'inherit' }}>
                Change
              </button>
            </div>

            {/* Receipt */}
            {receipt && (
              <div style={{ background: 'rgba(106,170,144,0.08)', border: '1px solid rgba(106,170,144,0.25)', borderRadius: 12, padding: 16, marginBottom: 14 }}>
                <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600, color: '#6AAA90' }}>✓ Payment recorded — {receipt.receiptNo}</p>
                <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.6)' }}>
                  {currency(receipt.amount)} via {receipt.paymentMode} · {receipt.date}
                  {receipt.whatsappSent ? ' · WhatsApp receipt sent' : (student.parent_phone ? ' · WhatsApp receipt could not be sent' : '')}
                </p>
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button onClick={() => window.print()}
                    style={{ padding: '7px 14px', background: '#E8A020', color: '#111113', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'inherit' }}>
                    🖨️ Print receipt
                  </button>
                  <button onClick={() => setReceipt(null)}
                    style={{ padding: '7px 14px', background: 'transparent', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 6, cursor: 'pointer', fontSize: 12, color: 'rgba(255,255,255,0.5)', fontFamily: 'inherit' }}>
                    Collect more
                  </button>
                </div>
              </div>
            )}

            {loading ? (
              <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.3)', textAlign: 'center' }}>Loading dues...</p>
            ) : duesError ? (
              <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: '#E05A5A' }}>
                ⚠️ Could not load this student's fees: {duesError}. Please try again.
              </div>
            ) : dues.length === 0 ? (
              <div style={{ ...S.card, textAlign: 'center', padding: '32px 20px' }}>
                <p style={{ fontSize: 32, marginBottom: 10 }}>📋</p>
                <p style={{ fontSize: 14, color: '#E8A020', fontWeight: 500 }}>No fees set up for this student yet</p>
                {/* A student whose fees are all paid still shows those fees below, marked Cleared.
                    An empty list means no fee was ever charged to this student, which is not the same as "all paid". */}
                <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)', marginTop: 4, lineHeight: 1.6 }}>
                  Nothing has been charged to this student, so there is nothing to collect.
                  {isPrincipal ? ' Fees are created on the Fee Structure screen.' : ' Ask the principal to set up the fees.'}
                </p>
                {isPrincipal && (
                  <Link to="/school/fee-structure" style={{ display: 'inline-block', marginTop: 10, fontSize: 12, color: '#5A9ADF' }}>
                    Open Fee Structure →
                  </Link>
                )}
              </div>
            ) : (
              <>
                {/* Fee dues */}
                <div style={S.card}>
                  <label style={S.label}>Select fees to collect · ఫీజులు ఎంచుకోండి</label>
                  {dues.map((due) => {
                    const balance  = balanceFor(due);
                    const isPaid   = balance <= 0;
                    const selected = selectedDueIds.includes(due.id);

                    return (
                      <div key={due.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', opacity: isPaid ? 0.4 : 1 }}>
                        <input type="checkbox" id={`fee-due-select-${due.id}`} name={`fee-due-select-${due.id}`} aria-label={`Select ${due.fee_type || due.category || 'fee'} to collect`} disabled={isPaid} checked={selected}
                          onChange={() => toggleDue(due.id)}
                          style={{ marginTop: 2, accentColor: '#E8A020', width: 16, height: 16, flexShrink: 0 }} />
                        <div style={{ flex: 1 }}>
                          <p style={{ margin: 0, fontWeight: 500, fontSize: 13, color: '#fff' }}>{due.fee_type || due.category || 'Fee'}</p>
                          <p style={{ margin: '3px 0 0', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
                            Due: {currency(due.amount_due)} · Paid: {currency(due.amount_due - balance)} · Balance: {currency(balance)}
                            {due.due_date ? ` · Due date: ${due.due_date}` : ''}
                            {isPaid ? ' — ✓ Cleared' : ''}
                          </p>
                          {Number(due.concession_amount) > 0 && (
                            <p style={{ margin: '2px 0 0', fontSize: 11, color: '#6AAA90' }}>
                              After {currency(due.concession_amount)} concession{due.concession_reason ? ` (${due.concession_reason})` : ''} — fee was {currency(due.list_amount)}
                            </p>
                          )}
                          {/* Partial amount entry */}
                          {selected && !isPaid && (
                            <div style={{ marginTop: 8 }}>
                              <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 4 }}>
                                Amount to collect (max {currency(balance)})
                              </p>
                              <input
                                id={`fee-custom-amount-${due.id}`} name={`fee-custom-amount-${due.id}`}
                                aria-label={`Amount to collect for ${due.fee_type || due.category || 'fee'}`}
                                value={customAmount[due.id] ?? ''}
                                onChange={(e) => updateCustomAmount(due.id, e.target.value)}
                                placeholder={String(balance)}
                                inputMode="numeric"
                                style={{ ...S.input(amountErrors[due.id]), width: 140, padding: '7px 10px', fontSize: 13 }}
                              />
                              {amountErrors[due.id] && (
                                <p style={S.fieldErr}>⚠ {amountErrors[due.id]}</p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {selectedDueIds.length > 0 && (
                  <div style={S.card}>
                    <label style={S.label}>Payment details · చెల్లింపు వివరాలు</label>

                    <div style={{ display: 'grid', gridTemplateColumns: isPrincipal ? '1fr 1fr' : '1fr', gap: 12, marginBottom: 14 }}>
                      <div>
                        <label htmlFor="fee-payment-mode" style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 6, display: 'block' }}>Payment mode</label>
                        <select id="fee-payment-mode" name="fee-payment-mode" value={paymentMode} onChange={(e) => { setPaymentMode(e.target.value); setTxnError(''); }}
                          style={S.select}>
                          {PAYMENT_MODES.map((m) => <option key={m}>{m}</option>)}
                        </select>
                        {/* Counter QR — same approach as HospitalBilling.
                            Only for UPI mode, and only when the branch
                            has actually set a UPI ID in Business Details.
                            "Online" mode is deliberately excluded: that
                            goes through the payment-link flow, which is
                            properly verified. */}
                        {paymentMode === 'UPI' && branchUpiId && totalToCollect > 0 && (
                          <div style={{ marginTop: 14 }}>
                            <UpiQrCode
                              upiId={branchUpiId}
                              payeeName={tenant?.orgName}
                              amount={totalToCollect}
                              note={`School fee${student?.full_name ? ` - ${student.full_name}` : ''}`}
                              size={180}
                            />
                          </div>
                        )}
                        {paymentMode === 'UPI' && !branchUpiId && (
                          <p style={{ margin: '8px 0 0', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
                            Set a UPI ID in Business Details to show a scannable QR code here.
                          </p>
                        )}
                      </div>
                      {isPrincipal && (
                      <div>
                        <label htmlFor="fee-discount-pct" style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 6, display: 'block' }}>Discount %</label>
                        <input
                          id="fee-discount-pct" name="fee-discount-pct"
                          value={discountPct}
                          onChange={(e) => updateDiscount(e.target.value)}
                          placeholder="0"
                          inputMode="numeric"
                          style={S.input(!!discountError)}
                        />
                        {discountError && <p style={S.fieldErr}>⚠ {discountError}</p>}
                      </div>
                      )}
                    </div>

                    {isPrincipal && discountPctNum > 0 && !discountError && (
                      <div style={{ marginBottom: 14 }}>
                        <label htmlFor="fee-discount-reason" style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 6, display: 'block' }}>
                          Reason for discount <span style={{ color: '#E05A5A' }}>*</span>
                        </label>
                        <input
                          id="fee-discount-reason" name="fee-discount-reason"
                          value={discountReason}
                          onChange={(e) => setDiscountReason(e.target.value.slice(0, 200))}
                          placeholder="e.g. Staff child, sibling, scholarship"
                          style={S.input(false)}
                        />
                      </div>
                    )}

                    {['UPI', 'Card', 'Online', 'DD', 'Cheque'].includes(paymentMode) && (
                      <div style={{ marginBottom: 14 }}>
                        <label htmlFor="fee-transaction-id" style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 6, display: 'block' }}>
                          Transaction ID / Reference number <span style={{ color: '#E05A5A' }}>*</span>
                        </label>
                        <input
                          id="fee-transaction-id" name="fee-transaction-id"
                          value={transactionId}
                          onChange={(e) => { setTransactionId(e.target.value); setTxnError(''); }}
                          placeholder="UPI ref / cheque no / DD no"
                          style={S.input(!!txnError)}
                        />
                        {txnError && <p style={S.fieldErr}>⚠ {txnError}</p>}
                      </div>
                    )}

                    {/* Totals */}
                    <div style={{ background: '#111113', borderRadius: 8, padding: '12px 14px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'rgba(255,255,255,0.5)', marginBottom: 4 }}>
                        <span>Subtotal</span><span>{currency(subtotal)}</span>
                      </div>
                      {discountAmount > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#6AAA90', marginBottom: 4 }}>
                          <span>Discount ({discountPct}%)</span><span>−{currency(discountAmount)}</span>
                        </div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 20, fontWeight: 700, color: '#fff', marginTop: 8 }}>
                        <span>Total to collect</span><span style={{ color: '#E8A020' }}>{currency(totalToCollect)}</span>
                      </div>
                    </div>
                  </div>
                )}

                {submitError && (
                  <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: '#E05A5A' }}>
                    ⚠️ {submitError}
                  </div>
                )}

                {selectedDueIds.length > 0 && (
                  <>
                    <button onClick={handleCollect} disabled={saving}
                      style={{ width: '100%', padding: 14, background: saving ? 'rgba(255,255,255,0.08)' : '#E8A020', color: saving ? 'rgba(255,255,255,0.3)' : '#111113', border: 'none', borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
                      {saving ? 'Recording payment...' : `✓ Collect ${currency(totalToCollect)}`}
                    </button>

                    {linkSent ? (
                      <div style={{ marginTop: 8, padding: 10, background: 'rgba(106,170,144,0.08)', border: '1px solid rgba(106,170,144,0.2)', borderRadius: 8, textAlign: 'center' }}>
                        <p style={{ margin: 0, fontSize: 12, color: '#6AAA90' }}>✓ Payment link sent via WhatsApp</p>
                      </div>
                    ) : (
                      <button onClick={sendPaymentLink} disabled={sendingLink || !student?.parent_phone}
                        title={!student?.parent_phone ? 'No WhatsApp number on file for this student' : ''}
                        style={{ width: '100%', marginTop: 8, padding: 12, background: 'transparent', color: student?.parent_phone ? '#5A9ADF' : 'rgba(255,255,255,0.25)', border: `1px solid ${student?.parent_phone ? 'rgba(90,154,223,0.3)' : 'rgba(255,255,255,0.1)'}`, borderRadius: 10, fontSize: 13, fontWeight: 600, cursor: (sendingLink || !student?.parent_phone) ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
                        {sendingLink ? 'Sending...' : `📱 Send payment link for ${currency(linkAmount)} — parent pays remotely`}
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
      </div>

      {/* Print-only receipt — hidden on screen, shown only when printing */}
      {receipt && (
        <div className="print-only" style={{ background: '#fff', color: '#000', padding: '32px 40px', fontFamily: 'serif', maxWidth: 640, margin: '0 auto' }}>
          <div style={{ textAlign: 'center', marginBottom: 24, borderBottom: '2px solid #000', paddingBottom: 16 }}>
            <h2 style={{ fontSize: 20, fontWeight: 700, margin: '0 0 4px' }}>{receipt.orgName}</h2>
            <h3 style={{ fontSize: 15, fontWeight: 700, margin: '10px 0 0', textTransform: 'uppercase', letterSpacing: 2 }}>Fee Receipt</h3>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 20 }}>
            <span>Receipt No: <strong>{receipt.receiptNo}</strong></span>
            <span>Date: <strong>{receipt.date}</strong></span>
          </div>

          <div style={{ marginBottom: 20, fontSize: 13, lineHeight: 1.8 }}>
            <div>Student: <strong>{receipt.student.full_name}</strong></div>
            <div>SID: <strong>{receipt.student.sid}</strong></div>
          </div>

          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginBottom: 16 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 10px', borderBottom: '1px solid #000' }}>Fee item</th>
                <th style={{ textAlign: 'right', padding: '6px 10px', borderBottom: '1px solid #000' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {receipt.items.map((item, i) => (
                <tr key={i}>
                  <td style={{ padding: '6px 10px', borderBottom: '1px solid #eee' }}>{item.label}</td>
                  <td style={{ textAlign: 'right', padding: '6px 10px', borderBottom: '1px solid #eee' }}>{currency(item.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', fontSize: 13, marginBottom: 30, gap: 4 }}>
            <div>Subtotal: {currency(receipt.subtotal)}</div>
            {receipt.discountPct > 0 && (
              <div>Discount ({receipt.discountPct}%): -{currency(receipt.discountAmount)}</div>
            )}
            <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>Total paid: {currency(receipt.amount)}</div>
          </div>

          <div style={{ fontSize: 13, marginBottom: 40 }}>
            Payment mode: <strong>{receipt.paymentMode}</strong>
            {receipt.transactionId ? ` · Ref: ${receipt.transactionId}` : ''}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ borderTop: '1px solid #000', paddingTop: 8, width: 180 }}>
                Authorised Signatory<br />
                <span style={{ fontSize: 11, color: '#555' }}>{receipt.orgName}</span>
              </div>
            </div>
          </div>

          <div style={{ marginTop: 20, padding: '6px 10px', background: '#f5f5f5', borderRadius: 4, fontSize: 10, color: '#888', fontFamily: 'monospace' }}>
            Receipt No: {receipt.receiptNo} · Generated: {new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
          </div>
        </div>
      )}

      <SchoolNav />
      <BugReporter screenName="fee_collection" />
    </div>
  );
}