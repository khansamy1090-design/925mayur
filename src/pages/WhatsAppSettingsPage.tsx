import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { formatBusinessDate, formatISTTime } from '../../shared/exact.ts';
import type {
  RouteId,
  WhatsAppCustomerConsentRow,
  WhatsAppSettingsSnapshot,
} from '../../shared/types.ts';
import { Modal } from '../components/Modal.tsx';
import { WhatsAppStatusBadge } from '../components/WhatsAppStatusBadge.tsx';
import { api } from '../lib/api.ts';

type TabKey = 'consent' | 'deliveries' | 'history' | 'failed' | 'support';

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Not yet connected';
  const datePart = iso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return iso;
  return `${formatBusinessDate(datePart)} · ${formatISTTime(iso)}`;
}

function ConsentEditModal({
  row,
  onClose,
  onSaved,
}: {
  row: WhatsAppCustomerConsentRow | null;
  onClose: () => void;
  onSaved: (snap: WhatsAppSettingsSnapshot) => void;
}) {
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
  const [optedOut, setOptedOut] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [botPaused, setBotPaused] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!row) return;
    setWhatsappNumber(row.whatsappNumber || row.registeredMobile || '');
    setPhoneVerified(row.phoneVerified);
    setWhatsappOptIn(row.whatsappOptIn);
    setOptedOut(row.optedOut);
    setAuthorized(row.authorized);
    setBotPaused(row.botPaused);
    setErr('');
  }, [row]);

  if (!row) return null;

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      const snap = await api.saveWhatsAppConsent(row.customerId, {
        whatsappNumber: whatsappNumber.trim(),
        phoneVerified,
        whatsappOptIn: optedOut ? false : whatsappOptIn,
        optedOut,
        authorized,
        botPaused: optedOut ? true : botPaused,
      });
      onSaved(snap);
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save consent settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(row)}
      onClose={onClose}
      title={`WhatsApp consent · ${row.customerName}`}
      subtitle={`Customer ${row.customerCode}. Changes update consent and bot metadata only — ledger records are never modified.`}
      footer={
        <>
          <button type="button" onClick={onClose} className="sd-btn sd-btn-secondary">Cancel</button>
          <button type="submit" form="sd-wa-consent-form" disabled={saving} className="sd-btn sd-btn-primary">
            {saving ? 'Saving…' : 'Save consent'}
          </button>
        </>
      }
    >
      <form id="sd-wa-consent-form" onSubmit={handleSave} className="space-y-4">
        {err && (
          <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">
            {err}
          </div>
        )}
        <div>
          <label className="sd-label">WhatsApp number (E.164 format)</label>
          <input
            className="sd-input sd-tabular"
            placeholder="+919876543210"
            value={whatsappNumber}
            onChange={(e) => setWhatsappNumber(e.target.value)}
            required
          />
          <p className="text-[12px] text-[#68758b] mt-1">
            Include country code, e.g. +919876543210. Never accept numbers typed in WhatsApp chat as proof of identity.
          </p>
        </div>

        <div className="space-y-2.5 pt-1">
          <label className="flex items-start gap-2.5 text-[13.5px] text-[#141e35] cursor-pointer">
            <input
              type="checkbox"
              className="w-4 h-4 mt-0.5 accent-[#245ef5]"
              checked={phoneVerified}
              onChange={(e) => setPhoneVerified(e.target.checked)}
            />
            <span>
              <strong>Phone verified</strong>
              <span className="block text-[12px] text-[#68758b]">Confirmed through an independent showroom or customer verification step.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-[13.5px] text-[#141e35] cursor-pointer">
            <input
              type="checkbox"
              className="w-4 h-4 mt-0.5 accent-[#245ef5]"
              checked={authorized}
              onChange={(e) => setAuthorized(e.target.checked)}
            />
            <span>
              <strong>Authorized for account queries</strong>
              <span className="block text-[12px] text-[#68758b]">Allows verified sessions to check balance, latest invoice, payment, or order status.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-[13.5px] text-[#141e35] cursor-pointer">
            <input
              type="checkbox"
              className="w-4 h-4 mt-0.5 accent-[#245ef5]"
              checked={optedOut ? false : whatsappOptIn}
              disabled={optedOut}
              onChange={(e) => setWhatsappOptIn(e.target.checked)}
            />
            <span>
              <strong>WhatsApp opt-in</strong>
              <span className="block text-[12px] text-[#68758b]">Customer has consented to receive finalized invoice PDFs on WhatsApp.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-[13.5px] text-[#141e35] cursor-pointer">
            <input
              type="checkbox"
              className="w-4 h-4 mt-0.5 accent-[#be243b]"
              checked={optedOut}
              onChange={(e) => {
                const next = e.target.checked;
                setOptedOut(next);
                if (next) {
                  setWhatsappOptIn(false);
                  setBotPaused(true);
                }
              }}
            />
            <span>
              <strong>Opted out (STOP)</strong>
              <span className="block text-[12px] text-[#68758b]">Suppresses all outbound messages and pauses automated replies.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-[13.5px] text-[#141e35] cursor-pointer">
            <input
              type="checkbox"
              className="w-4 h-4 mt-0.5 accent-[#b45309]"
              checked={optedOut ? true : botPaused}
              disabled={optedOut}
              onChange={(e) => setBotPaused(e.target.checked)}
            />
            <span>
              <strong>Bot replies paused</strong>
              <span className="block text-[12px] text-[#68758b]">Use during manual staff follow-up until ready to resume automation.</span>
            </span>
          </label>
        </div>
      </form>
    </Modal>
  );
}

export function WhatsAppSettingsPage({
  isOwner,
  onNavigateSettings,
}: {
  isOwner: boolean;
  onNavigateSettings: (r: RouteId) => void;
}) {
  const [snap, setSnap] = useState<WhatsAppSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [tab, setTab] = useState<TabKey>('consent');
  const [editingConsent, setEditingConsent] = useState<WhatsAppCustomerConsentRow | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);

  // Send Test Message form
  const [testTo, setTestTo] = useState('');
  const [testMessage, setTestMessage] = useState('');
  const [testBusy, setTestBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const data = await api.getWhatsAppSettings();
      setSnap(data);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to load WhatsApp integration settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateToggle = async (
    patch: Partial<{ automationEnabled: boolean; mode: 'test' | 'live'; autoInvoiceSending: boolean; autoCustomerReply: boolean }>,
    successMsg: string
  ) => {
    if (!isOwner) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const next = await api.updateWhatsAppSettings(patch);
      setSnap(next);
      setMsg(successMsg);
      setConfirmLive(false);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to update WhatsApp settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async (e: FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setTestBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await api.sendWhatsAppTestMessage({
        to: testTo.trim(),
        message: testMessage.trim() || undefined,
      });
      setSnap(res.snapshot);
      if (res.ok) {
        setMsg(`Test message accepted by webhook${res.messageId ? ` (ID: ${res.messageId})` : ''}.`);
        setTestMessage('');
      } else {
        setErr(res.error || `Test message was not accepted (${res.state}).`);
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not send test message.');
      // Refresh snapshot so any recorded error/log is shown honestly
      try {
        const refreshed = await api.getWhatsAppSettings();
        setSnap(refreshed);
      } catch {
        // ignore secondary error
      }
    } finally {
      setTestBusy(false);
    }
  };

  const handleIssueSession = async (customerId: string) => {
    setErr('');
    setMsg('');
    try {
      const next = await api.createWhatsAppSession(customerId, { ttlHours: 24 });
      setSnap(next);
      setMsg('Issued a 24-hour independent verified session for this customer.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not issue verified session.');
    }
  };

  const handleResumeBot = async (customerId: string, whatsappNumber: string) => {
    setErr('');
    setMsg('');
    try {
      const next = await api.resumeWhatsAppBot(customerId, { whatsappNumber });
      setSnap(next);
      setMsg('Bot replies resumed for this contact.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not resume bot.');
    }
  };

  const handleResolveTask = async (taskId: string) => {
    setErr('');
    setMsg('');
    try {
      const next = await api.resolveWhatsAppTask(taskId);
      setSnap(next);
      setMsg('Support task marked as resolved.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not resolve task.');
    }
  };

  const toneStyles: Record<WhatsAppSettingsSnapshot['statusTone'], { bg: string; color: string; dot: string }> = {
    neutral: { bg: '#f1f5f9', color: '#475569', dot: '#94a3b8' },
    amber: { bg: '#fff7ea', color: '#9a5b00', dot: '#f48924' },
    green: { bg: '#e4f8ee', color: '#00754f', dot: '#08af80' },
    red: { bg: '#fff0f2', color: '#be243b', dot: '#e11d48' },
  };

  const openTasksCount = snap ? snap.staffTasks.filter((t) => t.status !== 'resolved').length : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="sd-main-heading">WhatsApp integration</h1>
          <p className="text-[13.5px] text-[#68758b] mt-0.5">
            Server-side n8n automation controls, customer consent, delivery logs, and support handoff.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigateSettings('company-profile')}
            className="sd-btn sd-btn-secondary"
          >
            Company profile
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="sd-btn sd-btn-secondary"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {err && (
        <div className="rounded-xl bg-[#fff0f2] border border-[#f5c2c9] px-4 py-2.5 text-[13.5px] text-[#be243b] flex items-start gap-2">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <span>{err}</span>
        </div>
      )}
      {msg && (
        <div className="rounded-xl bg-[#e4f8ee] border border-[#b9ecd2] px-4 py-2.5 text-[13.5px] text-[#00754f] flex items-start gap-2">
          <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
          <span>{msg}</span>
        </div>
      )}

      {loading && !snap ? (
        <div className="sd-card p-10 text-center text-[14px] text-[#68758b]">Loading WhatsApp integration status…</div>
      ) : snap ? (
        <>
          {/* Top Overview: Status, Last Connection, Controls, Test Message */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-[var(--sd-gap)] items-stretch">
            {/* 1. Integration Status + 12. Last Successful Connection Time */}
            <div className="sd-card p-[22px] space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="sd-section-heading">Integration status</h2>
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] text-[12px] font-semibold whitespace-nowrap"
                  style={{
                    background: toneStyles[snap.statusTone].bg,
                    color: toneStyles[snap.statusTone].color,
                  }}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ background: toneStyles[snap.statusTone].dot }}
                  />
                  {snap.statusLabel}
                </span>
              </div>

              <div className="divide-y divide-[#edf1f7] text-[13.5px]">
                <div className="py-2 flex items-center justify-between gap-3">
                  <span className="text-[#68758b] inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Clock size={14} className="shrink-0" /> Last connection
                  </span>
                  <span className="font-medium text-[#141e35] sd-tabular text-right whitespace-nowrap">
                    {formatTimestamp(snap.lastSuccessfulConnectionAt)}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-3">
                  <span className="text-[#68758b]">Active mode</span>
                  <span className={`font-semibold uppercase text-[12px] ${snap.settings.mode === 'live' ? 'text-[#be243b]' : 'text-[#245ef5]'}`}>
                    {snap.settings.mode} mode
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-3">
                  <span className="text-[#68758b]">Server send gate</span>
                  <span className={`font-medium ${snap.envSendEnabled ? 'text-[#00754f]' : 'text-[#b45309]'}`}>
                    {snap.envSendEnabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
                {snap.lastConnectionError && (
                  <div className="py-2 flex items-start justify-between gap-3">
                    <span className="text-[#68758b]">Last error</span>
                    <span className="font-medium text-[#be243b] text-right sd-tabular">{snap.lastConnectionError}</span>
                  </div>
                )}
              </div>

              <div className="pt-1 space-y-1.5">
                <div className="text-[12px] font-semibold uppercase tracking-wide text-[#68758b]">
                  Server configuration (secrets hidden)
                </div>
                <div className="space-y-1">
                  {snap.envChecks.map((check) => (
                    <div
                      key={check.key}
                      className="flex items-start justify-between gap-2 rounded-lg bg-[#f8fafd] border border-[#edf1f7] px-2.5 py-1.5 text-[12.5px]"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[#141e35] truncate">{check.label}</div>
                        <div className="text-[11.5px] text-[#68758b]">{check.detail}</div>
                      </div>
                      <span className={`shrink-0 inline-flex items-center gap-1 font-medium ${check.configured ? 'text-[#00754f]' : 'text-[#94a3b8]'}`}>
                        {check.configured ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                        {check.configured ? 'OK' : 'Off'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* 2. Enable/Disable, 3. Test/Live Mode, 4. Auto Invoice, 5. Auto Reply */}
            <div className="sd-card p-[22px] space-y-4">
              <div className="flex items-center gap-2">
                <ShieldCheck size={19} className="text-[#245ef5]" />
                <h2 className="sd-section-heading">Automation controls</h2>
              </div>
              {!isOwner && (
                <div className="rounded-lg bg-[#f8fafd] border border-[#e3e8f0] px-3 py-2 text-[12.5px] text-[#68758b]">
                  Only the workspace owner can modify automation toggles or switch between Test and Live mode.
                </div>
              )}

              <div className="space-y-3 divide-y divide-[#edf1f7]">
                <label className="flex items-start justify-between gap-3 pt-1 cursor-pointer">
                  <div>
                    <div className="text-[14px] font-medium text-[#141e35]">WhatsApp automation</div>
                    <div className="text-[12.5px] text-[#68758b]">Master switch. Kept disabled until server setup and testing pass.</div>
                  </div>
                  <input
                    type="checkbox"
                    className="w-4 h-4 mt-1 accent-[#245ef5] shrink-0"
                    disabled={!isOwner || busy}
                    checked={snap.settings.automationEnabled}
                    onChange={(e) =>
                      void updateToggle(
                        { automationEnabled: e.target.checked },
                        e.target.checked ? 'WhatsApp automation enabled.' : 'WhatsApp automation disabled.'
                      )
                    }
                  />
                </label>

                <div className="pt-3 space-y-2">
                  <div className="text-[14px] font-medium text-[#141e35]">Environment mode</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={!isOwner || busy}
                      onClick={() => {
                        setConfirmLive(false);
                        if (snap.settings.mode !== 'test') {
                          void updateToggle({ mode: 'test' }, 'Switched to Test mode.');
                        }
                      }}
                      className={`h-9 rounded-lg border text-[13px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
                        snap.settings.mode === 'test'
                          ? 'bg-[#eaf1ff] border-[#245ef5] text-[#215df3]'
                          : 'bg-white border-[#e3e8f0] text-[#455269] hover:bg-[#f6f8fc]'
                      }`}
                    >
                      Test mode
                    </button>
                    <button
                      type="button"
                      disabled={!isOwner || busy}
                      onClick={() => {
                        if (snap.settings.mode === 'live') return;
                        setConfirmLive(true);
                      }}
                      className={`h-9 rounded-lg border text-[13px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
                        snap.settings.mode === 'live'
                          ? 'bg-[#fff0f2] border-[#be243b] text-[#be243b]'
                          : 'bg-white border-[#e3e8f0] text-[#455269] hover:bg-[#f6f8fc]'
                      }`}
                    >
                      Live mode
                    </button>
                  </div>
                  {confirmLive && (
                    <div className="rounded-lg bg-[#fff5f6] border border-[#f5c2c9] p-3 space-y-2 text-[12.5px] text-[#be243b]">
                      <div>
                        Switching to <strong>Live mode</strong> routes finalized invoices and replies to your live WhatsApp Business mapping when enabled. Confirm only after test verification is complete.
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void updateToggle({ mode: 'live' }, 'Switched to Live mode.')}
                          className="sd-btn sd-btn-danger !h-8 !px-3 !text-[12.5px]"
                        >
                          Confirm live mode
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmLive(false)}
                          className="sd-btn sd-btn-secondary !h-8 !px-3 !text-[12.5px]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <label className="flex items-start justify-between gap-3 pt-3 cursor-pointer">
                  <div>
                    <div className="text-[14px] font-medium text-[#141e35]">Automatic invoice sending</div>
                    <div className="text-[12.5px] text-[#68758b]">Send finalized sales invoice PDFs (30-min signed link) to opted-in customers.</div>
                  </div>
                  <input
                    type="checkbox"
                    className="w-4 h-4 mt-1 accent-[#245ef5] shrink-0"
                    disabled={!isOwner || busy}
                    checked={snap.settings.autoInvoiceSending}
                    onChange={(e) =>
                      void updateToggle(
                        { autoInvoiceSending: e.target.checked },
                        e.target.checked ? 'Automatic invoice sending turned on.' : 'Automatic invoice sending turned off.'
                      )
                    }
                  />
                </label>

                <label className="flex items-start justify-between gap-3 pt-3 cursor-pointer">
                  <div>
                    <div className="text-[14px] font-medium text-[#141e35]">Automatic customer reply</div>
                    <div className="text-[12.5px] text-[#68758b]">Allow verified sessions to query balance, invoice, payment, order, or silver rate.</div>
                  </div>
                  <input
                    type="checkbox"
                    className="w-4 h-4 mt-1 accent-[#245ef5] shrink-0"
                    disabled={!isOwner || busy}
                    checked={snap.settings.autoCustomerReply}
                    onChange={(e) =>
                      void updateToggle(
                        { autoCustomerReply: e.target.checked },
                        e.target.checked ? 'Automatic customer replies turned on.' : 'Automatic customer replies turned off.'
                      )
                    }
                  />
                </label>
              </div>

              {snap.settings.updatedAt && (
                <div className="text-[11.5px] text-[#68758b] pt-1">
                  Updated {formatTimestamp(snap.settings.updatedAt)}{snap.settings.updatedBy ? ` by ${snap.settings.updatedBy}` : ''}.
                </div>
              )}
            </div>

            {/* 11. Send Test Message */}
            <form onSubmit={handleSendTest} className="sd-card p-[22px] space-y-4">
              <div className="flex items-center gap-2">
                <Send size={18} className="text-[#245ef5]" />
                <h2 className="sd-section-heading">Send test message</h2>
              </div>
              <p className="text-[13px] text-[#68758b] leading-relaxed">
                Sends a real connectivity test event to your configured <span className="font-medium text-[#455269]">N8N_INVOICE_URL</span> webhook. Requests fail honestly if server secrets or sending gates are disabled.
              </p>
              <div>
                <label className="sd-label">Recipient WhatsApp number (E.164)</label>
                <input
                  className="sd-input sd-tabular"
                  placeholder="+919876543210"
                  value={testTo}
                  onChange={(e) => setTestTo(e.target.value)}
                  disabled={!isOwner || testBusy}
                  required
                />
              </div>
              <div>
                <label className="sd-label">Test message note (optional)</label>
                <input
                  className="sd-input"
                  placeholder="Connectivity check"
                  maxLength={240}
                  value={testMessage}
                  onChange={(e) => setTestMessage(e.target.value)}
                  disabled={!isOwner || testBusy}
                />
              </div>
              <button
                type="submit"
                disabled={!isOwner || testBusy}
                className="sd-btn sd-btn-primary w-full"
              >
                <MessageSquare size={15} />
                {testBusy ? 'Sending test…' : 'Send test message'}
              </button>
              {!snap.envSendEnabled && (
                <div className="text-[12px] text-[#9a5b00] bg-[#fff7ea] border border-[#f5d7a3] rounded-lg px-3 py-2">
                  Server gate <code className="font-semibold">WHATSAPP_SEND_ENABLED</code> is currently disabled, so real test dispatches are safely blocked.
                </div>
              )}
            </form>
          </div>

          {/* Tabbed Operational Sections (6, 7, 8, 9, 10) */}
          <div className="sd-card overflow-hidden">
            <div className="border-b border-[#e3e8f0] px-4 pt-2 flex flex-wrap gap-1 overflow-x-auto">
              {(
                [
                  { id: 'consent', label: `Customer consent (${snap.consents.length})` },
                  { id: 'deliveries', label: `Invoice delivery (${snap.deliveries.length})` },
                  { id: 'history', label: `Message history (${snap.messageHistory.length})` },
                  { id: 'failed', label: `Failed logs (${snap.failedLogs.length})` },
                  { id: 'support', label: `Human support (${openTasksCount})` },
                ] as { id: TabKey; label: string }[]
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-3.5 py-2.5 text-[13.5px] font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    tab === item.id
                      ? 'border-[#245ef5] text-[#215df3]'
                      : 'border-transparent text-[#68758b] hover:text-[#141e35]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {tab === 'consent' && (
              snap.consents.length === 0 ? (
                <div className="py-12 px-4 text-center text-[14px] text-[#68758b]">
                  No customers added yet. Add customers in Masters to manage WhatsApp opt-in and verification.
                </div>
              ) : (
                <div className="sd-table-wrap">
                  <table className="sd-table">
                    <thead>
                      <tr>
                        <th>Customer</th>
                        <th>WhatsApp number</th>
                        <th>Verified</th>
                        <th>Opt-in</th>
                        <th>Status</th>
                        <th>Verified session</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snap.consents.map((row) => (
                        <tr key={row.customerId}>
                          <td>
                            <div className="font-semibold text-[#141e35]">{row.customerName}</div>
                            <div className="text-[12px] text-[#68758b]">{row.customerCode}</div>
                          </td>
                          <td className="sd-tabular whitespace-nowrap">{row.whatsappNumber || '—'}</td>
                          <td>
                            <span className={`px-2 py-0.5 rounded-[6px] text-[12px] font-medium ${row.phoneVerified ? 'bg-[#e4f8ee] text-[#00754f]' : 'bg-[#f1f5f9] text-[#64748b]'}`}>
                              {row.phoneVerified ? 'Verified' : 'No'}
                            </span>
                          </td>
                          <td>
                            <span className={`px-2 py-0.5 rounded-[6px] text-[12px] font-medium ${row.optedOut ? 'bg-[#fff0f2] text-[#be243b]' : row.whatsappOptIn ? 'bg-[#e4f8ee] text-[#00754f]' : 'bg-[#f1f5f9] text-[#64748b]'}`}>
                              {row.optedOut ? 'Opted out' : row.whatsappOptIn ? 'Opted in' : 'Not opted in'}
                            </span>
                          </td>
                          <td>
                            {row.botPaused ? (
                              <span className="px-2 py-0.5 rounded-[6px] text-[12px] font-medium bg-[#fff2e4] text-[#b45309]">
                                Paused{row.botPausedReason ? ` · ${row.botPausedReason}` : ''}
                              </span>
                            ) : (
                              <span className="text-[12.5px] text-[#68758b]">Active</span>
                            )}
                          </td>
                          <td className="sd-tabular text-[12.5px] text-[#68758b] whitespace-nowrap">
                            {row.activeSessionUntil ? formatTimestamp(row.activeSessionUntil) : 'None'}
                          </td>
                          <td className="text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingConsent(row)}
                                className="text-[13px] font-medium text-[#215df3] hover:underline cursor-pointer"
                              >
                                Manage
                              </button>
                              {row.phoneVerified && row.authorized && !row.optedOut && (
                                <button
                                  type="button"
                                  onClick={() => void handleIssueSession(row.customerId)}
                                  className="text-[13px] text-[#00754f] hover:underline inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <UserCheck size={13} /> Verify 24h
                                </button>
                              )}
                              {row.botPaused && !row.optedOut && (
                                <button
                                  type="button"
                                  onClick={() => void handleResumeBot(row.customerId, row.whatsappNumber)}
                                  className="text-[13px] text-[#b45309] hover:underline cursor-pointer"
                                >
                                  Resume
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'deliveries' && (
              snap.deliveries.length === 0 ? (
                <div className="py-12 px-4 text-center text-[14px] text-[#68758b]">
                  No finalized invoice WhatsApp jobs recorded yet. Jobs are created automatically only after a committed sales invoice.
                </div>
              ) : (
                <div className="sd-table-wrap">
                  <table className="sd-table">
                    <thead>
                      <tr>
                        <th>Invoice</th>
                        <th>Mode</th>
                        <th>Status</th>
                        <th>Provider ID</th>
                        <th>Attempts</th>
                        <th>Updated</th>
                        <th>Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snap.deliveries.map((d) => (
                        <tr key={`${d.invoiceId}_${d.environment}`}>
                          <td className="font-semibold text-[#141e35] sd-tabular whitespace-nowrap">{d.invoiceNumber}</td>
                          <td className="uppercase text-[12px] font-medium text-[#68758b]">{d.environment}</td>
                          <td><WhatsAppStatusBadge summary={d} /></td>
                          <td className="sd-tabular text-[12.5px] text-[#455269]">{d.providerMessageId || '—'}</td>
                          <td className="sd-tabular">{d.attempts}</td>
                          <td className="sd-tabular text-[12.5px] text-[#68758b] whitespace-nowrap">{formatTimestamp(d.deliveryStatusAt || d.updatedAt)}</td>
                          <td className="text-[12.5px] text-[#68758b] max-w-[280px]">
                            {d.reconciliationRequired ? (
                              <span className="text-[#be243b] font-medium">{d.reconciliationNote}</span>
                            ) : d.staffReviewReason ? (
                              <span className="text-[#b45309]">{d.staffReviewReason}</span>
                            ) : d.deliveryErrorCode || d.lastErrorCode || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'history' && (
              snap.messageHistory.length === 0 ? (
                <div className="py-12 px-4 text-center text-[14px] text-[#68758b]">
                  No WhatsApp webhook or outbound message events recorded yet. Raw chat text and signed PDF URLs are never stored here.
                </div>
              ) : (
                <div className="sd-table-wrap">
                  <table className="sd-table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Direction</th>
                        <th>Mode</th>
                        <th>Event</th>
                        <th>Reference</th>
                        <th>Recipient</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snap.messageHistory.map((m) => (
                        <tr key={m.id}>
                          <td className="sd-tabular text-[12.5px] text-[#68758b] whitespace-nowrap">{formatTimestamp(m.timestamp)}</td>
                          <td className="capitalize text-[13px]">{m.direction}</td>
                          <td className="uppercase text-[12px] font-medium text-[#68758b]">{m.mode}</td>
                          <td className="font-medium text-[#141e35] whitespace-nowrap">{m.event}</td>
                          <td className="sd-tabular text-[12.5px]">{m.reference}</td>
                          <td className="sd-tabular text-[12.5px] text-[#68758b]">{m.maskedPhone}</td>
                          <td>
                            <span className={`px-2 py-0.5 rounded-[6px] text-[12px] font-medium ${
                              m.status === 'accepted' || m.status === 'delivered' || m.status === 'read' || m.status === 'replied_verified'
                                ? 'bg-[#e4f8ee] text-[#00754f]'
                                : m.status === 'failed' || m.status === 'rejected' || m.status === 'unconfirmed' || m.status === 'duplicate_attempt'
                                ? 'bg-[#fff0f2] text-[#be243b]'
                                : 'bg-[#f1f5f9] text-[#475569]'
                            }`}>
                              {m.status}
                            </span>
                            {m.errorCode && <span className="ml-1.5 text-[11.5px] text-[#be243b]">{m.errorCode}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'failed' && (
              snap.failedLogs.length === 0 ? (
                <div className="py-12 px-4 text-center text-[14px] text-[#68758b]">
                  No failed, rejected, or unconfirmed WhatsApp messages.
                </div>
              ) : (
                <div className="sd-table-wrap">
                  <table className="sd-table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Source</th>
                        <th>Mode</th>
                        <th>Reference</th>
                        <th>Status</th>
                        <th>Error code</th>
                        <th>Action / Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snap.failedLogs.map((f) => (
                        <tr key={f.id}>
                          <td className="sd-tabular text-[12.5px] text-[#68758b] whitespace-nowrap">{formatTimestamp(f.timestamp)}</td>
                          <td className="capitalize text-[13px]">{f.source}</td>
                          <td className="uppercase text-[12px] font-medium text-[#68758b]">{f.mode}</td>
                          <td className="sd-tabular font-semibold text-[#141e35]">{f.reference}</td>
                          <td>
                            <span className="px-2 py-0.5 rounded-[6px] text-[12px] font-medium bg-[#fff0f2] text-[#be243b]">
                              {f.status}
                            </span>
                          </td>
                          <td className="sd-tabular text-[12.5px] text-[#be243b]">{f.errorCode}</td>
                          <td className="text-[12.5px] text-[#455269] max-w-[300px]">{f.note || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'support' && (
              snap.staffTasks.length === 0 ? (
                <div className="py-12 px-4 text-center text-[14px] text-[#68758b]">
                  No human support handoffs or invoice review tasks queued.
                </div>
              ) : (
                <div className="sd-table-wrap">
                  <table className="sd-table">
                    <thead>
                      <tr>
                        <th>Created</th>
                        <th>Reason</th>
                        <th>Customer / Phone</th>
                        <th>Invoice</th>
                        <th>Notes</th>
                        <th>Status</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snap.staffTasks.map((t) => (
                        <tr key={t.id}>
                          <td className="sd-tabular text-[12.5px] text-[#68758b] whitespace-nowrap">{formatTimestamp(t.createdAt)}</td>
                          <td className="font-medium text-[#141e35] whitespace-nowrap">
                            {t.reason === 'human_handoff' ? 'Human handoff' : 'Invoice review'}
                          </td>
                          <td>
                            <div className="font-medium text-[#141e35]">{t.customerName || 'Unmatched contact'}</div>
                            <div className="text-[12px] text-[#68758b] sd-tabular">{t.whatsappNumber || '—'}</div>
                          </td>
                          <td className="sd-tabular text-[12.5px]">{t.invoiceNumber || '—'}</td>
                          <td className="text-[12.5px] text-[#455269] max-w-[260px]">{t.notes || '—'}</td>
                          <td>
                            <span className={`px-2 py-0.5 rounded-[6px] text-[12px] font-medium ${t.status === 'resolved' ? 'bg-[#e4f8ee] text-[#00754f]' : 'bg-[#fff2e4] text-[#b45309]'}`}>
                              {t.status}
                            </span>
                          </td>
                          <td className="text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              {t.customerId && t.reason === 'human_handoff' && (
                                <button
                                  type="button"
                                  onClick={() => void handleResumeBot(t.customerId!, t.whatsappNumber)}
                                  className="text-[13px] text-[#b45309] hover:underline cursor-pointer"
                                >
                                  Resume bot
                                </button>
                              )}
                              {t.status !== 'resolved' && (
                                <button
                                  type="button"
                                  onClick={() => void handleResolveTask(t.id)}
                                  className="text-[13px] font-medium text-[#00754f] hover:underline cursor-pointer"
                                >
                                  Resolve
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </div>
        </>
      ) : null}

      <ConsentEditModal
        row={editingConsent}
        onClose={() => setEditingConsent(null)}
        onSaved={(next) => {
          setSnap(next);
          setMsg('Customer WhatsApp consent updated.');
        }}
      />
    </div>
  );
}
