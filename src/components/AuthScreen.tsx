import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { DiamondMark } from './DiamondMark.tsx';
import type { SessionInfo } from '../../shared/types.ts';
import { api } from '../lib/api.ts';

export function LoadingSplash() {
  return (
    <div className="sd-auth-bg flex flex-col items-center justify-center p-6">
      <div className="flex items-center gap-3">
        <DiamondMark size={38} />
        <span className="text-[22px] font-bold tracking-[-0.03em] text-[#141e35]">Silverdesk</span>
      </div>
    </div>
  );
}

export function AuthScreen({
  session,
  onAuthenticated,
}: {
  session: SessionInfo;
  onAuthenticated: () => Promise<void>;
  onRetry?: () => Promise<void>;
}) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!identifier.trim() || !password) {
      setError('Enter your login ID / email and password.');
      return;
    }
    setPending(true);
    try {
      await api.login(identifier.trim(), password);
      await onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="sd-auth-bg flex items-center justify-center p-4">
      <div
        className="w-full bg-white px-[23px] sm:px-[38px] py-[34px] sm:py-[38px]"
        style={{
          maxWidth: '438px',
          borderRadius: '20px',
          border: '1px solid #e3e8f0',
          boxShadow: '0 10px 36px rgba(20, 30, 53, 0.065)',
        }}
      >
        <div className="flex items-center gap-3 mb-7">
          <DiamondMark size={36} />
          <span className="text-[21px] font-bold tracking-[-0.03em] text-[#141e35]">Silverdesk</span>
        </div>

        <h1 className="text-[25px] font-bold tracking-[-0.025em] text-[#141e35]">Sign in</h1>
        <p className="text-[14px] text-[#68758b] mt-1">
          Open your showroom and warehouse accounts.
        </p>

        {session.supabaseConnected && session.supabaseHost && (
          <div className="mt-3.5 inline-flex items-center gap-2 rounded-lg bg-[#e4f8ee] border border-[#b9ecd2] px-3 py-1.5 text-[12.5px] font-medium text-[#00754f]">
            <span className="w-2 h-2 rounded-full bg-[#08af80]" />
            <span>Supabase connected · {session.supabaseHost}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="sd-login-id" className="sd-label">
              Login ID or email
            </label>
            <input
              id="sd-login-id"
              type="text"
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder={session.supabaseConnected ? 'admin or name@company.com' : 'Enter trial ID or email'}
              className="sd-input !h-[48px] !rounded-[10px]"
              required
            />
          </div>

          <div>
            <label htmlFor="sd-password" className="sd-label">
              Password
            </label>
            <div className="relative">
              <input
                id="sd-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="sd-input !h-[48px] !rounded-[10px] pr-11"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-md text-[#68758b] hover:text-[#141e35] cursor-pointer"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3.5 py-2.5 text-[13px] text-[#be243b]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={pending}
            className="w-full h-[48px] rounded-[10px] bg-[#245ef5] hover:bg-[#1c4fd6] text-white text-[15px] font-semibold cursor-pointer disabled:opacity-60 transition-colors"
          >
            {pending ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        {session.usingDefaultPassword && session.trialLoginId && (
          <div className="mt-5 rounded-xl bg-[#f6f8fc] border border-[#e3e8f0] px-3.5 py-3 text-[12.5px] text-[#455269] space-y-1">
            <div className="font-semibold text-[#141e35]">Initial trial login</div>
            <div>
              ID: <code className="font-semibold text-[#141e35]">{session.trialLoginId}</code> · Password:{' '}
              <code className="font-semibold text-[#141e35]">silverdesk123</code>
            </div>
            <div className="text-[11.5px] text-[#68758b]">
              Change this password inside Settings after signing in.
            </div>
          </div>
        )}

        <div className="mt-5 flex items-center justify-center gap-1.5 text-[12.5px] text-[#68758b]">
          <Lock size={13} />
          <span>Protected owner access</span>
        </div>
      </div>
    </div>
  );
}
