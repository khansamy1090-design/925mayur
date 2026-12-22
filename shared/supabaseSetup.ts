export const STORAGE_BUCKET_SQL = `-- Silverdesk Private Logo Storage Bucket (max 1.5 MB, PNG/JPEG/WebP only)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'silverdesk-logos',
  'silverdesk-logos',
  false,
  1572864,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do nothing;`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(String(value || '').trim());
}

/** Escape SQL single-quoted literal content by doubling single quotes and stripping control chars. */
export function escapeSqlLiteral(value: string): string {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/'/g, "''")
    .trim();
}

/**
 * Safely substitute placeholders in seed_owner_template.sql.
 * Leaves placeholder markers untouched when an input is empty or UUID is invalid.
 */
export function formatOwnerSeedSql(
  templateSql: string,
  fields: { ownerUuid?: string; ownerEmail?: string; ownerName?: string }
): { sql: string; ready: boolean; uuidValid: boolean } {
  const rawUuid = String(fields.ownerUuid || '').trim();
  const rawEmail = String(fields.ownerEmail || '').trim().toLowerCase();
  const rawName = String(fields.ownerName || '').trim();

  const uuidValid = isValidUuid(rawUuid);
  const safeUuid = uuidValid ? rawUuid : '<OWNER_AUTH_USER_UUID>';
  const safeEmail = rawEmail ? escapeSqlLiteral(rawEmail) : '<OWNER_EMAIL>';
  const safeName = rawName ? escapeSqlLiteral(rawName) : '<OWNER_NAME>';

  const sql = templateSql
    .replaceAll('<OWNER_AUTH_USER_UUID>', safeUuid)
    .replaceAll('<OWNER_EMAIL>', safeEmail)
    .replaceAll('<OWNER_NAME>', safeName);

  return {
    sql,
    ready: uuidValid && Boolean(rawEmail) && Boolean(rawName),
    uuidValid,
  };
}

export function buildEnvTemplate(appUrl: string, supabaseUrl?: string | null): string {
  const safeAppUrl = String(appUrl || 'https://your-app.example.com').trim();
  const safeSbUrl = String(supabaseUrl || '').trim();
  return [
    '# Silverdesk — Environment Variables (copy into Vercel / server env)',
    '# NEVER commit real keys to GitHub. Keep SUPABASE_SERVICE_ROLE_KEY server-only.',
    `SUPABASE_URL=${safeSbUrl}`,
    'SUPABASE_PUBLISHABLE_KEY=<PASTE_YOUR_PUBLISHABLE_OR_ANON_KEY>',
    'SUPABASE_SERVICE_ROLE_KEY=<OPTIONAL_SERVICE_ROLE_KEY>',
    `APP_URL=${safeAppUrl}`,
    'SESSION_SIGNING_SECRET=<RANDOM_32_CHAR_SECRET>',
    'ALLOW_LOCAL_PREVIEW=',
  ].join('\n');
}
