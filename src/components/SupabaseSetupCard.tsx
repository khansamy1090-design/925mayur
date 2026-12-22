import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileCode2,
  KeyRound,
  Link2,
  TerminalSquare,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import { formatOwnerSeedSql } from '../../shared/supabaseSetup.ts';
import type { SupabaseSqlScriptId, SupabaseSqlScriptsPayload } from '../../shared/types.ts';

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below for sandboxed iframes
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function SupabaseSetupCard({ projectHost }: { projectHost: string | null }) {
  const [data, setData] = useState<SupabaseSqlScriptsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [activeId, setActiveId] = useState<SupabaseSqlScriptId>('001_schema');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showEnv, setShowEnv] = useState(false);

  // Interactive helper fields for Step 6 (Owner Bootstrap SQL)
  const [ownerUuid, setOwnerUuid] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerName, setOwnerName] = useState('');

  useEffect(() => {
    let alive = true;
    api
      .getSupabaseSqlScripts()
      .then((res) => {
        if (alive) setData(res);
      })
      .catch((error) => {
        if (alive) setErr(error instanceof Error ? error.message : 'Could not load Supabase SQL setup scripts.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const flashCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 2000);
  };

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextSafe(text);
    if (ok) flashCopied(key);
    else setErr('Clipboard copy was blocked by your browser. Select the SQL text and copy manually.');
  };

  const activeScript = useMemo(
    () => data?.scripts.find((s) => s.id === activeId) ?? data?.scripts[0] ?? null,
    [data, activeId]
  );

  const ownerSeedResult = useMemo(() => {
    if (!activeScript || activeScript.id !== '006_owner_seed') return null;
    return formatOwnerSeedSql(activeScript.sql, { ownerUuid, ownerEmail, ownerName });
  }, [activeScript, ownerUuid, ownerEmail, ownerName]);

  const displaySql = ownerSeedResult ? ownerSeedResult.sql : activeScript?.sql ?? '';
  const lineCount = displaySql ? displaySql.split('\n').length : 0;

  return (
    <div className="sd-card p-[22px] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <TerminalSquare size={20} className="text-[#245ef5] shrink-0 mt-0.5" />
          <div>
            <h2 className="sd-section-heading">SQL Editor &amp; Setup Guide</h2>
            <p className="text-[13px] text-[#68758b] mt-0.5">
              Copy and paste directly into <strong>Supabase Dashboard → SQL Editor → New query → Run</strong>. Everything needed to connect is right here.
            </p>
          </div>
        </div>

        {data && (
          <button
            type="button"
            onClick={() => handleCopy('combined_core', data.combinedCoreSql)}
            className="sd-btn sd-btn-primary shrink-0"
          >
            {copiedKey === 'combined_core' ? <Check size={15} /> : <Copy size={15} />}
            {copiedKey === 'combined_core' ? 'Core SQL copied!' : 'Copy Core SQL (1–3 + 5)'}
          </button>
        )}
      </div>

      {err && (
        <div className="rounded-xl bg-[#fff0f2] border border-[#f5c2c9] px-4 py-2.5 text-[13px] text-[#be243b]">
          {err}
        </div>
      )}

      {/* Quick 6-step Checklist */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {[
          {
            n: '1',
            title: 'Get Supabase API keys',
            desc: 'Supabase → Project Settings → API. Copy Project URL, Publishable/Anon Key, and optional Service Role Key.',
          },
          {
            n: '2',
            title: 'Run Core SQL (1–3 + 5)',
            desc: 'Click "Copy Core SQL" above, paste into SQL Editor → New query, and press Run.',
          },
          {
            n: '3',
            title: 'WhatsApp SQL (optional)',
            desc: 'Only if using n8n WhatsApp automation, run tab 4. WhatsApp in SQL Editor.',
          },
          {
            n: '4',
            title: 'Create Owner user',
            desc: 'Supabase → Authentication → Users → Add user. Copy the created User UUID.',
          },
          {
            n: '5',
            title: 'Run 6. Owner Seed SQL',
            desc: 'Open tab 6. Owner Seed below, paste UUID / email / name, copy and run it in SQL Editor.',
          },
          {
            n: '6',
            title: 'Connect & stay connected',
            desc: 'Paste keys in the Connect Supabase box above. Once saved, it never disconnects unless you press Disconnect.',
          },
        ].map((step) => (
          <div
            key={step.n}
            className="rounded-xl bg-[#f6f8fc] border border-[#e3e8f0] px-3.5 py-2.5 flex items-start gap-2.5"
          >
            <span className="w-5 h-5 rounded-full bg-[#245ef5] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
              {step.n}
            </span>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-[#141e35]">{step.title}</div>
              <div className="text-[12px] text-[#68758b] leading-snug mt-0.5">{step.desc}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Script Tabs + Code Viewer */}
      {loading ? (
        <div className="rounded-xl bg-[#f8fafd] border border-[#e3e8f0] px-4 py-8 text-center text-[13.5px] text-[#68758b]">
          Loading SQL setup scripts…
        </div>
      ) : data && activeScript ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Supabase SQL scripts">
            {data.scripts.map((s) => {
              const active = s.id === activeScript.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveId(s.id)}
                  className={`px-3 py-1.5 rounded-lg text-[12.5px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#eaf1ff] border-[#b7ceff] text-[#215df3]'
                      : 'bg-white border-[#e3e8f0] text-[#455269] hover:bg-[#f6f8fc] hover:text-[#141e35]'
                  }`}
                >
                  {s.shortLabel}
                  {s.optional ? <span className="ml-1 text-[11px] opacity-75">(opt)</span> : null}
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-[#e3e8f0] bg-[#f8fafd] p-3.5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <FileCode2 size={16} className="text-[#245ef5] shrink-0" />
                  <span className="text-[14px] font-semibold text-[#141e35]">
                    Step {activeScript.step}: {activeScript.title}
                  </span>
                  <span className="text-[11.5px] text-[#68758b] font-mono bg-white border border-[#e3e8f0] rounded px-1.5 py-0.5">
                    {activeScript.filename}
                  </span>
                </div>
                <p className="text-[12.5px] text-[#68758b] mt-1">{activeScript.description}</p>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(activeScript.id, displaySql)}
                className="sd-btn sd-btn-secondary shrink-0"
              >
                {copiedKey === activeScript.id ? (
                  <>
                    <Check size={15} className="text-[#00754f]" />
                    <span className="text-[#00754f]">Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy size={15} />
                    Copy SQL
                  </>
                )}
              </button>
            </div>

            {/* Interactive Owner Seed filler for Step 6 */}
            {activeScript.id === '006_owner_seed' && (
              <div className="rounded-lg bg-white border border-[#e3e8f0] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[#141e35]">
                    Auto-fill owner details (optional helper)
                  </span>
                  {ownerSeedResult?.ready ? (
                    <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#00754f]">
                      <CheckCircle2 size={14} /> Ready to copy &amp; run
                    </span>
                  ) : (
                    <span className="text-[12px] text-[#68758b]">
                      {ownerUuid && !ownerSeedResult?.uuidValid
                        ? 'Enter a valid UUID (from Supabase Auth → Users)'
                        : 'Fill all 3 fields to replace placeholders automatically'}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <div>
                    <label className="text-[11.5px] font-medium text-[#455269] block mb-1">
                      Owner Auth User UUID
                    </label>
                    <input
                      type="text"
                      className="sd-input font-mono text-[12.5px]"
                      placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                      value={ownerUuid}
                      onChange={(e) => setOwnerUuid(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-[11.5px] font-medium text-[#455269] block mb-1">
                      Owner Email
                    </label>
                    <input
                      type="email"
                      className="sd-input text-[13px]"
                      placeholder="owner@yourshowroom.com"
                      value={ownerEmail}
                      onChange={(e) => setOwnerEmail(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-[11.5px] font-medium text-[#455269] block mb-1">
                      Owner Full Name
                    </label>
                    <input
                      type="text"
                      className="sd-input text-[13px]"
                      placeholder="Showroom Owner"
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* SQL code block */}
            <div className="rounded-lg overflow-hidden border border-[#1e293b] bg-[#0f172a]">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-[#1e293b] bg-[#162033] text-[11.5px] text-[#94a3b8] font-mono">
                <span>PostgreSQL · {lineCount} lines</span>
                <span>{projectHost ? `Target: ${projectHost}` : 'Supabase SQL Editor'}</span>
              </div>
              <pre className="p-3.5 text-[12px] leading-relaxed font-mono text-[#e2e8f0] overflow-x-auto max-h-[320px] overflow-y-auto whitespace-pre">
                <code>{displaySql}</code>
              </pre>
            </div>
          </div>

          {/* Auth URL & .env template helpers */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
            <div className="rounded-xl border border-[#e3e8f0] bg-[#f8fafd] px-3.5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Link2 size={16} className="text-[#245ef5] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[#141e35]">
                    Auth Site URL (URL Configuration)
                  </div>
                  <div className="text-[12px] font-mono text-[#455269] truncate mt-0.5">
                    {data.appUrl}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('app_url', data.appUrl)}
                className="sd-btn sd-btn-secondary shrink-0"
              >
                {copiedKey === 'app_url' ? <Check size={14} className="text-[#00754f]" /> : <Copy size={14} />}
                {copiedKey === 'app_url' ? 'Copied' : 'Copy'}
              </button>
            </div>

            <div className="rounded-xl border border-[#e3e8f0] bg-[#f8fafd] px-3.5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <KeyRound size={16} className="text-[#245ef5] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[#141e35]">
                    Production .env Template (placeholders only)
                  </div>
                  <div className="text-[12px] text-[#68758b] mt-0.5">
                    For Vercel / server deployment — zero real secrets shown.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowEnv((v) => !v)}
                  className="sd-btn sd-btn-secondary"
                  aria-expanded={showEnv}
                >
                  {showEnv ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  {showEnv ? 'Hide' : 'View'}
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy('env_template', data.envTemplate)}
                  className="sd-btn sd-btn-secondary"
                >
                  {copiedKey === 'env_template' ? <Check size={14} className="text-[#00754f]" /> : <Copy size={14} />}
                  {copiedKey === 'env_template' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          </div>

          {showEnv && (
            <div className="rounded-lg overflow-hidden border border-[#1e293b] bg-[#0f172a]">
              <pre className="p-3.5 text-[12px] leading-relaxed font-mono text-[#e2e8f0] overflow-x-auto whitespace-pre">
                <code>{data.envTemplate}</code>
              </pre>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
