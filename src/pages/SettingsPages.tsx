import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Eye,
  EyeOff,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Unplug,
  Upload,
} from 'lucide-react';
import { ALL_MODULES } from '../../shared/constants.ts';
import { formatBusinessDate, formatISTTime } from '../../shared/exact.ts';
import type {
  ApprovedDevice,
  AuditEvent,
  CompanyProfile,
  ModuleKey,
  RouteId,
  SecuritySettings,
  SupabaseConnectionStatus,
  SyncStatus,
  UserAccount,
} from '../../shared/types.ts';
import { ChangePasswordCard } from '../components/ChangePasswordCard.tsx';
import { DiamondMark } from '../components/DiamondMark.tsx';
import { Modal } from '../components/Modal.tsx';
import { SupabaseSetupCard } from '../components/SupabaseSetupCard.tsx';
import { api } from '../lib/api.ts';
import { downloadTablePDF } from '../lib/pdf.ts';

export function CompanyProfilePage({
  profile,
  onProfileUpdated,
  onGoSupabase,
  onGoWhatsApp,
}: {
  profile: CompanyProfile;
  onProfileUpdated: (p: CompanyProfile) => void;
  onGoSupabase: () => void;
  onGoWhatsApp: () => void;
}) {
  const [companyName, setCompanyName] = useState(profile.companyName);
  const [mobile, setMobile] = useState(profile.mobile);
  const [email, setEmail] = useState(profile.email);
  const [website, setWebsite] = useState(profile.website);
  const [gstin, setGstin] = useState(profile.gstin);
  const [pan, setPan] = useState(profile.pan);
  const [address, setAddress] = useState(profile.address);
  const [invoiceNote, setInvoiceNote] = useState(profile.invoiceNote);
  const [saving, setSaving] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoErr, setLogoErr] = useState('');
  const [logoMsg, setLogoMsg] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCompanyName(profile.companyName);
    setMobile(profile.mobile);
    setEmail(profile.email);
    setWebsite(profile.website);
    setGstin(profile.gstin);
    setPan(profile.pan);
    setAddress(profile.address);
    setInvoiceNote(profile.invoiceNote);
  }, [profile]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!companyName.trim() || !address.trim()) {
      setErr('Company name and address are required.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.saveProfile({
        companyName: companyName.trim(),
        mobile: mobile.trim(),
        email: email.trim(),
        website: website.trim(),
        gstin: gstin.trim().toUpperCase(),
        pan: pan.trim().toUpperCase(),
        address: address.trim(),
        invoiceNote: invoiceNote.trim(),
        expectedVersion: profile.version,
      });
      onProfileUpdated(res.profile);
      setMsg('Company profile saved.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const prepareLogoDataUrl = async (file: File): Promise<string> => {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const allowedMime = [
      'image/png',
      'image/x-png',
      'image/jpeg',
      'image/jpg',
      'image/pjpeg',
      'image/webp',
      'image/gif',
      'image/bmp',
      'image/svg+xml',
    ];
    const allowedExt = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'];
    const looksLikeImage = allowedMime.includes(file.type.toLowerCase()) || (!file.type && allowedExt.includes(ext)) || allowedExt.includes(ext);
    if (!looksLikeImage) {
      throw new Error('Please select a PNG, JPG, WebP, GIF, BMP, or SVG logo image.');
    }
    if (file.size > 15 * 1024 * 1024) {
      throw new Error('Selected file is too large (max 15 MB before compression).');
    }

    const rawDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.readAsDataURL(file);
    });

    // Decode & rasterize on canvas to fix mismatched extensions, shrink huge photos, and output crisp PNG/JPEG for PDFs
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode this image. Try saving it as PNG or JPG and upload again.'));
      el.src = rawDataUrl;
    });

    const MAX_DIM = 800;
    const natW = img.naturalWidth || 400;
    const natH = img.naturalHeight || 400;
    const scale = Math.min(1, MAX_DIM / Math.max(natW, natH));
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawDataUrl;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    // Prefer crisp lossless PNG (keeps transparent logo background)
    let out = canvas.toDataURL('image/png');
    const approxBytes = (d: string) => Math.floor(((d.split(',')[1] || '').length * 3) / 4);

    // If PNG is still large (e.g. photo logo), compress cleanly to JPEG on white background
    if (approxBytes(out) > 1.2 * 1024 * 1024) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      out = canvas.toDataURL('image/jpeg', 0.85);
      if (approxBytes(out) > 1.2 * 1024 * 1024) {
        out = canvas.toDataURL('image/jpeg', 0.7);
      }
    }
    return out;
  };

  const handleLogoUpload = async (file: File) => {
    setErr('');
    setMsg('');
    setLogoErr('');
    setLogoMsg('');
    setLogoBusy(true);
    try {
      const normalizedDataUrl = await prepareLogoDataUrl(file);
      const res = await api.uploadLogo(normalizedDataUrl);
      onProfileUpdated(res.profile);
      setLogoMsg(`Logo uploaded (v${res.profile.logoVersion}).`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Logo upload failed.';
      setLogoErr(message);
    } finally {
      setLogoBusy(false);
    }
  };

  const handleRemoveLogo = async () => {
    setErr('');
    setMsg('');
    setLogoErr('');
    setLogoMsg('');
    setLogoBusy(true);
    try {
      const res = await api.uploadLogo(null);
      onProfileUpdated(res.profile);
      setLogoMsg('Custom logo removed. PDFs will use the Silverdesk mark.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not remove logo.';
      setLogoErr(message);
    } finally {
      setLogoBusy(false);
    }
  };

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'Company-profile.pdf',
        title: 'Company profile',
        company: profile,
        columns: [
          { header: 'Field', widthRatio: 1.2 },
          { header: 'Value', widthRatio: 2.4 },
        ],
        rows: [
          ['Company name', profile.companyName || '—'],
          ['Mobile', profile.mobile || '—'],
          ['Email', profile.email || '—'],
          ['Website', profile.website || '—'],
          ['GSTIN', profile.gstin || '—'],
          ['PAN', profile.pan || '—'],
          ['Address', profile.address || '—'],
          ['Invoice note', profile.invoiceNote || '—'],
          ['Logo version', String(profile.logoVersion)],
        ],
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Company profile</h1>
        <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
          <Download size={16} />
          <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
        </button>
      </div>

      {err && <div className="rounded-xl bg-[#fff0f2] border border-[#f5c2c9] px-4 py-2.5 text-[13.5px] text-[#be243b]">{err}</div>}
      {msg && <div className="rounded-xl bg-[#e4f8ee] border border-[#b9ecd2] px-4 py-2.5 text-[13.5px] text-[#00754f]">{msg}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-[var(--sd-gap)] items-start">
        <form onSubmit={save} className="sd-card p-[22px] lg:col-span-2 space-y-4">
          <h2 className="sd-section-heading">Business details</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label className="sd-label">Company name <span className="text-[#c82034]">*</span></label>
              <input className="sd-input" value={companyName} onChange={(e) => setCompanyName(e.target.value)} required />
            </div>
            <div>
              <label className="sd-label">Mobile number</label>
              <input className="sd-input" type="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            </div>
            <div>
              <label className="sd-label">Email</label>
              <input className="sd-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div>
              <label className="sd-label">Website</label>
              <input className="sd-input" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </div>
            <div>
              <label className="sd-label">GSTIN</label>
              <input className="sd-input uppercase" value={gstin} onChange={(e) => setGstin(e.target.value)} />
            </div>
            <div>
              <label className="sd-label">PAN</label>
              <input className="sd-input uppercase" value={pan} onChange={(e) => setPan(e.target.value)} />
            </div>
            <div className="sm:col-span-2">
              <label className="sd-label">Company address <span className="text-[#c82034]">*</span></label>
              <textarea className="sd-input py-2.5 min-h-[76px]" value={address} onChange={(e) => setAddress(e.target.value)} required />
            </div>
            <div className="sm:col-span-2">
              <label className="sd-label">Invoice note</label>
              <textarea className="sd-input py-2.5 min-h-[64px]" value={invoiceNote} onChange={(e) => setInvoiceNote(e.target.value)} placeholder="Shown before totals on issued invoices" />
            </div>
          </div>
          <div className="pt-2">
            <button type="submit" disabled={saving} className="sd-btn sd-btn-primary">
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>

        <div className="space-y-5">
          <div className="sd-card p-[22px] space-y-4">
            <h2 className="sd-section-heading">Company logo</h2>
            <div className="rounded-xl border border-dashed border-[#cfd7e3] bg-[#f8fafd] p-6 flex flex-col items-center justify-center gap-2">
              {profile.logoDataUrl ? (
                <img src={profile.logoDataUrl} alt="Company logo" className="max-h-[84px] max-w-full object-contain" />
              ) : (
                <DiamondMark size={56} />
              )}
              <div className="text-[12px] text-[#68758b] text-center">
                Used in PDF headers and faint 4.4% watermark. PNG, JPG, WebP, GIF, or SVG (auto-resized for crisp PDFs).
              </div>
            </div>
            {logoErr && (
              <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[12.5px] text-[#be243b]">
                {logoErr}
              </div>
            )}
            {logoMsg && (
              <div className="rounded-lg bg-[#e4f8ee] border border-[#b9ecd2] px-3 py-2 text-[12.5px] text-[#00754f]">
                {logoMsg}
              </div>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleLogoUpload(f);
                e.target.value = '';
              }}
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={logoBusy}
                onClick={() => fileRef.current?.click()}
                className="sd-btn sd-btn-secondary flex-1"
              >
                <Upload size={15} /> {logoBusy ? 'Uploading…' : 'Upload logo'}
              </button>
              {profile.logoDataUrl && (
                <button
                  type="button"
                  disabled={logoBusy}
                  onClick={handleRemoveLogo}
                  className="sd-btn sd-btn-danger"
                >
                  <Trash2 size={15} /> Remove
                </button>
              )}
            </div>
          </div>

          <div className="sd-card p-[22px] space-y-3">
            <h2 className="sd-section-heading">Cloud workspace</h2>
            <p className="text-[13.5px] text-[#68758b]">
              View connection status, approved devices, and sync revision.
            </p>
            <button type="button" onClick={onGoSupabase} className="sd-btn sd-btn-secondary w-full">
              <Database size={16} /> Supabase settings
            </button>
          </div>

          <div className="sd-card p-[22px] space-y-3">
            <h2 className="sd-section-heading">WhatsApp integration</h2>
            <p className="text-[13.5px] text-[#68758b]">
              Configure n8n automation, customer opt-ins, invoice delivery status, and human support handoff.
            </p>
            <button type="button" onClick={onGoWhatsApp} className="sd-btn sd-btn-secondary w-full">
              <MessageSquare size={16} /> WhatsApp settings
            </button>
          </div>
        </div>
      </div>

      <ChangePasswordCard />
    </div>
  );
}

export function SupabasePage({
  projectHost,
  revision,
  lastSyncAt,
  security,
  devices,
  isOwner,
  onSyncNow,
  onSignOut,
  onSecurityUpdated,
  onDevicesChanged,
  onGoWhatsApp,
}: {
  mode: 'supabase' | 'local_preview';
  projectHost: string | null;
  revision: number;
  lastSyncAt: string | null;
  syncStatus: SyncStatus;
  security: SecuritySettings;
  devices: ApprovedDevice[];
  isOwner: boolean;
  onSyncNow: () => Promise<void>;
  onSignOut: () => void;
  onSecurityUpdated: (s: SecuritySettings) => void;
  onDevicesChanged: (d: ApprovedDevice[]) => void;
  onGoWhatsApp: () => void;
}) {
  const [sbStatus, setSbStatus] = useState<SupabaseConnectionStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [projectUrl, setProjectUrl] = useState('');
  const [publishableKey, setPublishableKey] = useState('');
  const [serviceRoleKey, setServiceRoleKey] = useState('');
  const [showPubKey, setShowPubKey] = useState(false);
  const [showSvcKey, setShowSvcKey] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const s = await api.getSupabaseStatus();
        if (active) setSbStatus(s);
      } catch (error) {
        if (active) setErr(error instanceof Error ? error.message : 'Unable to load Supabase status.');
      } finally {
        if (active) setLoadingStatus(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const handleConnect = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!projectUrl.trim() || !publishableKey.trim()) {
      setErr('Enter your Supabase Project URL and Publishable / Anon Key.');
      return;
    }
    setConnecting(true);
    try {
      const status = await api.connectSupabase({
        projectUrl: projectUrl.trim(),
        publishableKey: publishableKey.trim(),
        serviceRoleKey: serviceRoleKey.trim() || undefined,
      });
      setSbStatus(status);
      setProjectUrl('');
      setPublishableKey('');
      setServiceRoleKey('');
      setMsg(
        status.dbSyncReady
          ? 'Supabase connected with live PostgreSQL sync active! All records save directly to your Supabase database until you click Disconnect.'
          : status.dbSyncMessage
      );
      await onSyncNow();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not connect to Supabase.');
    } finally {
      setConnecting(false);
    }
  };

  const handleTest = async () => {
    setErr('');
    setMsg('');
    setTesting(true);
    try {
      const res = await api.testSupabaseConnection();
      setSbStatus(res.status);
      setMsg(res.status.dbSyncReady ? 'Verified! Live PostgreSQL database sync is active.' : res.status.dbSyncMessage);
      await onSyncNow();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Connection test failed. Saved settings remain active.');
      try {
        const s = await api.getSupabaseStatus();
        setSbStatus(s);
      } catch {
        // ignore secondary error
      }
    } finally {
      setTesting(false);
    }
  };

  const handleDisconnect = async () => {
    setErr('');
    setMsg('');
    setDisconnecting(true);
    try {
      const status = await api.disconnectSupabase();
      setSbStatus(status);
      setDisconnectOpen(false);
      setMsg('Supabase disconnected. You can reconnect anytime by entering your project details.');
      await onSyncNow();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not disconnect Supabase.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      await onSyncNow();
      const s = await api.getSupabaseStatus();
      setSbStatus(s);
    } finally {
      setSyncing(false);
    }
  };

  const handleApprove = async () => {
    if (!deviceLabel.trim()) return;
    setErr('');
    try {
      const res = await api.approveDevice(deviceLabel.trim());
      onDevicesChanged([...devices, res.device]);
      setDeviceLabel('');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not approve device.');
    }
  };

  const handleRevoke = async (id: string) => {
    setErr('');
    try {
      const res = await api.revokeDevice(id);
      onDevicesChanged(devices.map((d) => (d.id === id ? res.device : d)));
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not revoke device.');
    }
  };

  const toggleApprovedMode = async () => {
    try {
      const res = await api.updateSecurity({ approvedDeviceMode: !security.approvedDeviceMode });
      onSecurityUpdated(res.security);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Update failed.');
    }
  };

  const isConnected = Boolean(sbStatus?.connected);
  const displayHost = sbStatus?.projectHost || projectHost || 'Not connected';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="sd-main-heading">Supabase &amp; Account</h1>
          <p className="text-[13.5px] text-[#68758b] mt-0.5">
            Connect your Supabase project once — it stays connected permanently until you manually disconnect.
          </p>
        </div>
        <button type="button" onClick={onGoWhatsApp} className="sd-btn sd-btn-secondary">
          <MessageSquare size={16} /> WhatsApp integration
        </button>
      </div>

      {err && <div className="rounded-xl bg-[#fff0f2] border border-[#f5c2c9] px-4 py-2.5 text-[13.5px] text-[#be243b]">{err}</div>}
      {msg && (
        <div className="rounded-xl bg-[#e4f8ee] border border-[#b9ecd2] px-4 py-2.5 text-[13.5px] text-[#00754f] flex items-start gap-2">
          <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
          <span>{msg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-[var(--sd-gap)] items-stretch">
        <div className="sd-card p-[22px] flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="sd-section-heading">Connection status</h2>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] text-[12px] font-semibold ${
                isConnected ? 'bg-[#e4f8ee] text-[#00754f]' : 'bg-[#f1f5f9] text-[#475569]'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${isConnected ? 'bg-[#08af80]' : 'bg-[#94a3b8]'}`} />
              {loadingStatus ? 'Checking…' : isConnected ? 'Connected (Persistent)' : 'Not connected'}
            </span>
          </div>

          <div className="divide-y divide-[#edf1f7] text-[13.5px]">
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#68758b]">Project</span>
              <span className="font-medium text-[#141e35] sd-tabular">{displayHost}</span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#68758b]">Publishable / Anon Key</span>
              <span className={`font-medium ${sbStatus?.publishableKeyConfigured ? 'text-[#00754f]' : 'text-[#68758b]'}`}>
                {sbStatus?.publishableKeyConfigured ? 'Saved on server (hidden)' : 'Not set'}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#68758b]">Service Role Key</span>
              <span className={`font-medium ${sbStatus?.serviceRoleKeyConfigured ? 'text-[#00754f]' : 'text-[#b45309]'}`}>
                {sbStatus?.serviceRoleKeyConfigured ? 'Saved on server (hidden)' : 'Needed for live DB sync'}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#68758b]">Database sync</span>
              <span className={`font-semibold text-right ${sbStatus?.dbSyncReady ? 'text-[#00754f]' : 'text-[#b45309]'}`}>
                {loadingStatus
                  ? 'Checking…'
                  : sbStatus?.dbSyncReady
                    ? 'Live PostgreSQL sync active'
                    : sbStatus?.dbSyncState === 'tables_missing'
                      ? 'SQL tables missing'
                      : sbStatus?.dbSyncState === 'needs_service_key'
                        ? 'Service Role Key needed'
                        : sbStatus?.dbSyncState === 'connection_error'
                          ? 'Database check failed'
                          : 'Local memory only'}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#68758b]">Connected since</span>
              <span className="font-medium text-[#141e35] sd-tabular">
                {sbStatus?.connectedAt ? `${formatBusinessDate(sbStatus.connectedAt.slice(0, 10))} · ${formatISTTime(sbStatus.connectedAt)}` : '—'}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#68758b]">Last sync</span>
              <span className="font-medium text-[#141e35] sd-tabular">
                {lastSyncAt ? `${formatBusinessDate(lastSyncAt.slice(0, 10))} · ${formatISTTime(lastSyncAt)}` : '—'}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#68758b]">Revision</span>
              <span className="font-medium text-[#141e35] sd-tabular">{revision}</span>
            </div>
            {sbStatus?.lastError && (
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-[#68758b]">Last check note</span>
                <span className="font-medium text-[#be243b] text-right">{sbStatus.lastError}</span>
              </div>
            )}
          </div>

          {sbStatus && !loadingStatus && (
            <div
              className={`rounded-lg border px-3 py-2 text-[12px] leading-relaxed ${
                sbStatus.dbSyncReady
                  ? 'bg-[#e4f8ee] border-[#b9ecd2] text-[#00754f]'
                  : 'bg-[#fff7ed] border-[#fed7aa] text-[#9a3412]'
              }`}
            >
              {sbStatus.dbSyncMessage}
            </div>
          )}

          <div className="flex flex-wrap gap-2.5 pt-2 mt-auto">
            {isConnected && (
              <button type="button" onClick={handleTest} disabled={testing} className="sd-btn sd-btn-primary">
                <RefreshCw size={15} className={testing ? 'animate-spin' : ''} />
                {testing ? 'Testing…' : 'Test connection'}
              </button>
            )}
            <button type="button" onClick={handleSync} disabled={syncing} className="sd-btn sd-btn-secondary">
              <RefreshCw size={15} className={syncing ? 'animate-spin' : ''} />
              {syncing ? 'Syncing…' : 'Sync now'}
            </button>
            {isConnected && isOwner && (
              <button type="button" onClick={() => setDisconnectOpen(true)} className="sd-btn sd-btn-danger">
                <Unplug size={15} /> Disconnect
              </button>
            )}
            <button type="button" onClick={onSignOut} className="sd-btn sd-btn-secondary ml-auto">
              <LogOut size={15} /> Sign out
            </button>
          </div>
        </div>

        <form onSubmit={handleConnect} className="sd-card p-[22px] space-y-4">
          <div className="flex items-center gap-2.5">
            <Database size={19} className="text-[#245ef5]" />
            <div>
              <h2 className="sd-section-heading">
                {isConnected ? 'Update Supabase credentials' : 'Connect Supabase'}
              </h2>
              <p className="text-[12.5px] text-[#68758b]">
                Verified live before saving. Stored securely on the server and never sent back to the browser.
              </p>
            </div>
          </div>

          {!isOwner ? (
            <div className="rounded-lg bg-[#f8fafd] border border-[#e3e8f0] px-3.5 py-2.5 text-[13px] text-[#68758b]">
              Only the workspace owner can connect or disconnect Supabase.
            </div>
          ) : (
            <>
              <div>
                <label className="sd-label">
                  Supabase Project URL <span className="text-[#c82034]">*</span>
                </label>
                <input
                  type="url"
                  className="sd-input"
                  placeholder="https://your-project-ref.supabase.co"
                  value={projectUrl}
                  onChange={(e) => setProjectUrl(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="sd-label">
                  Publishable / Anon Key <span className="text-[#c82034]">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showPubKey ? 'text' : 'password'}
                    className="sd-input pr-10"
                    placeholder="Enter publishable or anon key"
                    value={publishableKey}
                    onChange={(e) => setPublishableKey(e.target.value)}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPubKey((v) => !v)}
                    aria-label={showPubKey ? 'Hide key' : 'Show key'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded text-[#68758b] hover:text-[#141e35] cursor-pointer"
                  >
                    {showPubKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <label className="sd-label">Service Role Key (server-only, required for full DB sync)</label>
                <div className="relative">
                  <input
                    type={showSvcKey ? 'text' : 'password'}
                    className="sd-input pr-10"
                    placeholder="Paste service_role key so all records save to Supabase"
                    value={serviceRoleKey}
                    onChange={(e) => setServiceRoleKey(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSvcKey((v) => !v)}
                    aria-label={showSvcKey ? 'Hide service role key' : 'Show service role key'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded text-[#68758b] hover:text-[#141e35] cursor-pointer"
                  >
                    {showSvcKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div className="rounded-lg bg-[#f6f8fc] border border-[#e3e8f0] px-3 py-2 text-[12px] text-[#455269]">
                Once connected, your Supabase link stays saved permanently across reloads and restarts until you manually press <strong>Disconnect</strong>. Signing out does not disconnect Supabase.
              </div>

              <button type="submit" disabled={connecting} className="sd-btn sd-btn-primary w-full">
                <Database size={16} />
                {connecting ? 'Verifying & connecting…' : isConnected ? 'Verify & update connection' : 'Connect Supabase'}
              </button>
            </>
          )}
        </form>
      </div>

      <SupabaseSetupCard projectHost={sbStatus?.projectHost || projectHost || null} />

      <ChangePasswordCard />

      <Modal
        open={disconnectOpen}
        onClose={() => setDisconnectOpen(false)}
        title="Disconnect Supabase?"
        subtitle="Your saved Supabase credentials will be removed from this server until you reconnect them."
        footer={
          <>
            <button type="button" onClick={() => setDisconnectOpen(false)} className="sd-btn sd-btn-secondary">
              Keep connected
            </button>
            <button type="button" onClick={handleDisconnect} disabled={disconnecting} className="sd-btn sd-btn-danger">
              <Unplug size={15} />
              {disconnecting ? 'Disconnecting…' : 'Yes, disconnect'}
            </button>
          </>
        }
      >
        <p className="text-[13.5px] text-[#455269] leading-relaxed">
          Your Supabase database itself will not be deleted or modified. You can reconnect anytime by entering your Project URL and Publishable / Anon Key again.
        </p>
      </Modal>

      {isOwner && (
        <div className="sd-card p-[22px] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ShieldCheck size={20} className="text-[#245ef5]" />
              <div>
                <h2 className="sd-section-heading">Approved devices &amp; security</h2>
                <p className="text-[13px] text-[#68758b]">
                  Default limit: {security.maxApprovedDevices} active devices (e.g. 3 computers and 1 mobile).
                </p>
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-[13.5px] font-medium text-[#141e35] cursor-pointer">
              <input
                type="checkbox"
                checked={security.approvedDeviceMode}
                onChange={toggleApprovedMode}
                className="w-4 h-4 accent-[#245ef5]"
              />
              Enforce approved-device mode
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              className="sd-input sm:max-w-[280px]"
              placeholder="e.g. Showroom Counter PC"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
            />
            <button type="button" onClick={handleApprove} className="sd-btn sd-btn-primary">
              <Plus size={16} /> Approve device
            </button>
          </div>

          {devices.length === 0 ? (
            <div className="text-[13.5px] text-[#68758b] py-3">No devices enrolled yet.</div>
          ) : (
            <div className="sd-table-wrap border border-[#e3e8f0] rounded-lg">
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>Device label</th>
                    <th>User</th>
                    <th>Last active</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td className="font-medium text-[#141e35]">{d.label}</td>
                      <td>{d.userEmail}</td>
                      <td className="sd-tabular">{formatBusinessDate(d.lastActiveAt.slice(0, 10))}</td>
                      <td>{d.revokedAt ? <span className="text-[#be243b] font-medium">Revoked</span> : <span className="text-[#00754f] font-medium">Active</span>}</td>
                      <td className="text-right">
                        {!d.revokedAt && (
                          <button type="button" onClick={() => void handleRevoke(d.id)} className="text-[13px] text-[#be243b] hover:underline cursor-pointer">
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function UserManagementPage({
  users,
  company,
  isOwner,
  onUsersChanged,
}: {
  users: UserAccount[];
  company: CompanyProfile;
  isOwner: boolean;
  onUsersChanged: (next: UserAccount[]) => void;
}) {
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<UserAccount | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'Owner' | 'Staff' | 'Accountant'>('Staff');
  const [status, setStatus] = useState<'Active' | 'Inactive'>('Active');
  const [modules, setModules] = useState<ModuleKey[]>(['Dashboard']);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  const openAdd = () => {
    setEditing(null);
    setFullName('');
    setEmail('');
    setRole('Staff');
    setStatus('Active');
    setModules(['Dashboard']);
    setErr('');
    setDialogOpen(true);
  };

  const openEdit = (u: UserAccount) => {
    setEditing(u);
    setFullName(u.fullName);
    setEmail(u.email);
    setRole(u.role);
    setStatus(u.status);
    setModules([...u.modules]);
    setErr('');
    setDialogOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      const res = await api.saveUser({ id: editing?.id, fullName, email, role, status, modules });
      if (editing) onUsersChanged(users.map((u) => (u.id === editing.id ? res.user : u)));
      else onUsersChanged([...users, res.user]);
      setDialogOpen(false);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not save user.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) => u.fullName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q) || u.code.toLowerCase().includes(q));
  }, [users, search]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'User-management.pdf',
        title: 'User management',
        company,
        columns: [
          { header: 'User', widthRatio: 1.6 },
          { header: 'Role', widthRatio: 0.9 },
          { header: 'Module access', widthRatio: 2.0 },
          { header: 'Status', widthRatio: 0.8 },
        ],
        rows: filtered.map((u) => [
          `${u.fullName} (${u.code})`,
          u.role,
          u.isOwner ? 'All modules' : u.modules.join(', ') || 'None',
          u.status,
        ]),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">User management</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
          {isOwner && (
            <button type="button" onClick={openAdd} className="sd-btn sd-btn-primary">
              <Plus size={16} /> Add user
            </button>
          )}
        </div>
      </div>

      <div className="relative w-full sm:w-[300px]">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
        <input className="sd-input pl-9" placeholder="Search users…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      <div className="sd-card overflow-hidden">
        <div className="sd-table-wrap">
          <table className="sd-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Module access</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((u) => (
                <tr key={u.id} className={isOwner ? 'sd-row-click' : ''} onClick={() => isOwner && openEdit(u)}>
                  <td>
                    <div className="font-semibold text-[#141e35]">{u.fullName} <span className="text-[12px] font-normal text-[#68758b]">({u.code})</span></div>
                    <div className="text-[12px] text-[#68758b]">{u.email}</div>
                  </td>
                  <td>{u.role}</td>
                  <td>{u.isOwner ? 'All modules' : u.modules.join(', ') || 'None'}</td>
                  <td>
                    <span className={`px-2 py-0.5 rounded-[6px] text-[12px] font-medium ${u.status === 'Active' ? 'bg-[#e4f8ee] text-[#00754f]' : 'bg-[#eff3f8] text-[#475569]'}`}>
                      {u.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={editing ? 'Edit user' : 'Add user'}
        subtitle="Permissions are enforced on the server. Inactive accounts lose access immediately."
        footer={
          <>
            <button type="button" onClick={() => setDialogOpen(false)} className="sd-btn sd-btn-secondary">Cancel</button>
            <button type="submit" form="sd-user-form" disabled={saving} className="sd-btn sd-btn-primary">
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Add user'}
            </button>
          </>
        }
      >
        <form id="sd-user-form" onSubmit={handleSave} className="space-y-4">
          {err && <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">{err}</div>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="sd-label">Full name <span className="text-[#c82034]">*</span></label>
              <input className="sd-input" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
            </div>
            <div>
              <label className="sd-label">Email <span className="text-[#c82034]">*</span></label>
              <input className="sd-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div>
              <label className="sd-label">Role</label>
              <select className="sd-input" value={role} disabled={Boolean(editing?.isOwner)} onChange={(e) => setRole(e.target.value as any)}>
                {editing?.isOwner && <option value="Owner">Owner</option>}
                <option value="Staff">Staff</option>
                <option value="Accountant">Accountant</option>
              </select>
            </div>
            <div>
              <label className="sd-label">Status</label>
              <select className="sd-input" value={status} disabled={Boolean(editing?.isOwner)} onChange={(e) => setStatus(e.target.value as any)}>
                <option value="Active">Active</option>
                <option value="Inactive">Inactive</option>
              </select>
            </div>
          </div>
          <div>
            <label className="sd-label mb-2">Module access</label>
            <div className="grid grid-cols-2 gap-2">
              {ALL_MODULES.map((mod) => {
                const checked = editing?.isOwner || modules.includes(mod);
                return (
                  <label key={mod} className="flex items-center gap-2 text-[13.5px] text-[#141e35] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={Boolean(editing?.isOwner)}
                      className="w-4 h-4 accent-[#245ef5]"
                      onChange={() =>
                        setModules((prev) => (prev.includes(mod) ? prev.filter((x) => x !== mod) : [...prev, mod]))
                      }
                    />
                    {mod}
                  </label>
                );
              })}
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export function AuditTrailsPage({
  events,
  company,
}: {
  events: AuditEvent[];
  company: CompanyProfile;
}) {
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return events;
    return events.filter(
      (ev) =>
        ev.action.toLowerCase().includes(q) ||
        ev.actorName.toLowerCase().includes(q) ||
        ev.recordRef.toLowerCase().includes(q) ||
        ev.reason.toLowerCase().includes(q) ||
        ev.details.toLowerCase().includes(q)
    );
  }, [events, search]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'Audit-trails.pdf',
        title: 'Audit trails',
        subtitle: `${filtered.length} events (descending)`,
        company,
        columns: [
          { header: 'Date', widthRatio: 0.95 },
          { header: 'Time', widthRatio: 0.8 },
          { header: 'User', widthRatio: 1.0 },
          { header: 'Action', widthRatio: 1.6 },
          { header: 'Record', widthRatio: 1.0 },
        ],
        rows: filtered.map((ev) => [
          formatBusinessDate(ev.businessDate),
          formatISTTime(ev.timestamp),
          ev.actorName,
          ev.action + (ev.reason ? ` — ${ev.reason}` : ''),
          ev.recordRef,
        ]),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Audit trails</h1>
        <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
          <Download size={16} />
          <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-[320px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
          <input className="sd-input pl-9" placeholder="Search activity, user, record…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="text-[13px] text-[#68758b] sd-tabular">{filtered.length} {filtered.length === 1 ? 'event' : 'events'}</div>
      </div>

      <div className="sd-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">No audit events recorded yet.</div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Time</th>
                  <th>User</th>
                  <th>Action</th>
                  <th>Record</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((ev) => (
                  <tr key={ev.id}>
                    <td className="sd-tabular whitespace-nowrap text-[#68758b]">{formatBusinessDate(ev.businessDate)}</td>
                    <td className="sd-tabular whitespace-nowrap text-[#68758b]">{formatISTTime(ev.timestamp)}</td>
                    <td className="font-medium text-[#141e35] whitespace-nowrap">{ev.actorName}</td>
                    <td>
                      <span className="text-[#141e35]">{ev.action}</span>
                      {(ev.reason || ev.details) && (
                        <span className="block text-[12px] text-[#68758b]">{ev.reason || ev.details}</span>
                      )}
                    </td>
                    <td className="sd-tabular font-medium text-[#141e35] whitespace-nowrap">{ev.recordRef}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export type { RouteId };
