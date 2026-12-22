import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { ROUTE_LABELS, TRANSACTION_META } from '../../shared/constants.ts';
import type { Customer, ItemMaster, ModuleKey, RouteId, TransactionRecord, UserAccount } from '../../shared/types.ts';
import { formatBusinessDate, formatINR } from '../../shared/exact.ts';
import { Modal } from './Modal.tsx';

const SCREEN_MODULE: Record<RouteId, ModuleKey> = {
  dashboard: 'Dashboard',
  shortcuts: 'Dashboard',
  inwards: 'Inwards',
  outwards: 'Outwards',
  payments: 'Payments',
  stock: 'Stock',
  customers: 'Masters',
  staff: 'Masters',
  items: 'Masters',
  packets: 'Masters',
  'customer-ledger': 'Customer ledger',
  'silver-register': 'Registers',
  'cash-register': 'Registers',
  'daily-reports': 'Reports',
  'financial-reports': 'Reports',
  'rate-cut-report': 'Reports',
  'all-transactions': 'Reports',
  'company-profile': 'Settings',
  supabase: 'Settings',
  whatsapp: 'Settings',
  'user-management': 'Settings',
  'audit-trails': 'Settings',
};

const SCREEN_ENTRIES: { route: RouteId; label: string }[] = (Object.entries(ROUTE_LABELS) as [RouteId, string][]).map(
  ([route, label]) => ({ route, label })
);

export function SearchDialog({
  open,
  onClose,
  customers,
  items,
  transactions,
  user,
  onNavigate,
  onOpenParty,
  onOpenStockItem,
  onOpenTransaction,
}: {
  open: boolean;
  onClose: () => void;
  customers: Customer[];
  items: ItemMaster[];
  transactions: TransactionRecord[];
  user?: UserAccount;
  onNavigate: (route: RouteId) => void;
  onOpenParty: (partyId: string) => void;
  onOpenStockItem: (itemId: string) => void;
  onOpenTransaction: (tx: TransactionRecord) => void;
}) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const q = query.trim().toLowerCase();

  const results = useMemo(() => {
    const allowedScreens = user
      ? SCREEN_ENTRIES.filter((s) => user.isOwner || user.modules.includes(SCREEN_MODULE[s.route]))
      : SCREEN_ENTRIES;
    const screens = (q ? allowedScreens.filter((s) => s.label.toLowerCase().includes(q)) : allowedScreens).slice(0, 4);

    const custHits = q
      ? customers
          .filter(
            (c) =>
              c.name.toLowerCase().includes(q) ||
              c.code.toLowerCase().includes(q) ||
              c.mobile.toLowerCase().includes(q) ||
              c.city.toLowerCase().includes(q)
          )
          .slice(0, 5)
      : [];

    const itemHits = q
      ? items
          .filter(
            (it) =>
              it.code.toLowerCase().includes(q) ||
              it.name.toLowerCase().includes(q) ||
              it.category.toLowerCase().includes(q)
          )
          .slice(0, 5)
      : [];

    const txHits = (q
      ? transactions.filter((t) => {
          const party = t.partySnapshot?.name?.toLowerCase() || '';
          const rem = (t.remarks || t.reasonForExpense || '').toLowerCase();
          const lineMatch = t.lines.some(
            (l) => l.itemCode.toLowerCase().includes(q) || l.itemName.toLowerCase().includes(q)
          );
          return (
            t.reference.toLowerCase().includes(q) ||
            party.includes(q) ||
            t.location.toLowerCase().includes(q) ||
            rem.includes(q) ||
            lineMatch
          );
        })
      : [...transactions].reverse()
    ).slice(0, 6);

    return { screens, custHits, itemHits, txHits };
  }, [q, customers, items, transactions]);

  const totalHits =
    results.screens.length + results.custHits.length + results.itemHits.length + results.txHits.length;

  const selectFirst = () => {
    if (results.screens[0]) {
      onNavigate(results.screens[0].route);
      onClose();
    } else if (results.custHits[0]) {
      onOpenParty(results.custHits[0].id);
      onClose();
    } else if (results.itemHits[0]) {
      onOpenStockItem(results.itemHits[0].id);
      onClose();
    } else if (results.txHits[0]) {
      onOpenTransaction(results.txHits[0]);
      onClose();
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Search Silverdesk" maxWidth="600px">
      <div className="relative mb-4">
        <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#68758b]" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              selectFirst();
            }
          }}
          placeholder="Search customers, items, bills…"
          className="sd-input pl-10 !h-[44px]"
        />
      </div>

      {totalHits === 0 ? (
        <div className="py-10 text-center text-[14px] text-[#68758b]">
          No matches found for “{query}”.
        </div>
      ) : (
        <div className="space-y-4">
          {results.screens.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8390a5] mb-1.5 px-1">
                Screens
              </div>
              <div className="space-y-0.5">
                {results.screens.map((s) => (
                  <button
                    key={s.route}
                    type="button"
                    onClick={() => {
                      onNavigate(s.route);
                      onClose();
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[14px] font-medium text-[#141e35] hover:bg-[#eaf1ff] hover:text-[#215df3] cursor-pointer"
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.custHits.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8390a5] mb-1.5 px-1">
                Customers
              </div>
              <div className="space-y-0.5">
                {results.custHits.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      onOpenParty(c.id);
                      onClose();
                    }}
                    className="w-full px-3 py-2 rounded-lg flex items-center justify-between text-left hover:bg-[#f4f7fc] cursor-pointer"
                  >
                    <div>
                      <div className="text-[14px] font-medium text-[#141e35]">{c.name}</div>
                      <div className="text-[12px] text-[#68758b]">{c.code}{c.city ? ` · ${c.city}` : ''}</div>
                    </div>
                    {c.mobile && <span className="text-[12.5px] text-[#68758b] sd-tabular">{c.mobile}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.itemHits.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8390a5] mb-1.5 px-1">
                Items
              </div>
              <div className="space-y-0.5">
                {results.itemHits.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => {
                      onOpenStockItem(it.id);
                      onClose();
                    }}
                    className="w-full px-3 py-2 rounded-lg flex items-center justify-between text-left hover:bg-[#f4f7fc] cursor-pointer"
                  >
                    <div>
                      <div className="text-[14px] font-medium text-[#141e35]">{it.name}</div>
                      <div className="text-[12px] text-[#68758b]">{it.code}{it.category ? ` · ${it.category}` : ''}</div>
                    </div>
                    <span className="text-[12px] text-[#68758b]">{it.defaultBillingMethod}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.txHits.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8390a5] mb-1.5 px-1">
                {q ? 'Transactions' : 'Recent transactions'}
              </div>
              <div className="space-y-0.5">
                {results.txHits.map((tx) => (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => {
                      onOpenTransaction(tx);
                      onClose();
                    }}
                    className="w-full px-3 py-2 rounded-lg flex items-center justify-between text-left hover:bg-[#f4f7fc] cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[#141e35] truncate">
                        {tx.reference} · {tx.partySnapshot?.name || tx.reasonForExpense || TRANSACTION_META[tx.type].meaning}
                      </div>
                      <div className="text-[12px] text-[#68758b]">
                        {formatBusinessDate(tx.businessDate)} · {tx.location}
                      </div>
                    </div>
                    <span className="text-[13.5px] font-semibold text-[#141e35] sd-tabular ml-3 shrink-0">
                      {formatINR(tx.totalAmountPaise)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
