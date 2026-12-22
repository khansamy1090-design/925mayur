import { useMemo, useState } from 'react';
import { Download, Pencil, Plus, Search } from 'lucide-react';
import { formatGrams } from '../../shared/exact.ts';
import type {
  CompanyProfile,
  Customer,
  ItemMaster,
  LocationScope,
  PacketPreset,
  StaffMember,
} from '../../shared/types.ts';
import { downloadTablePDF } from '../lib/pdf.ts';

function MasterHeader({
  title,
  addLabel,
  onAdd,
  onPdf,
  pdfBusy,
  search,
  onSearch,
  placeholder,
  count,
}: {
  title: string;
  addLabel: string;
  onAdd: () => void;
  onPdf: () => void;
  pdfBusy: boolean;
  search: string;
  onSearch: (v: string) => void;
  placeholder: string;
  count: number;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">{title}</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="button" onClick={onPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
          <button type="button" onClick={onAdd} className="sd-btn sd-btn-primary">
            <Plus size={17} />
            <span>{addLabel}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-[340px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={placeholder}
            className="sd-input pl-9"
          />
        </div>
        <div className="text-[13px] text-[#68758b] sd-tabular">
          {count} {count === 1 ? 'record' : 'records'}
        </div>
      </div>
    </>
  );
}

export function CustomersPage({
  customers,
  company,
  onAdd,
  onEdit,
  onOpenLedger,
}: {
  customers: Customer[];
  company: CompanyProfile;
  onAdd: () => void;
  onEdit: (c: Customer) => void;
  onOpenLedger: (partyId: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q) ||
        c.gstin.toLowerCase().includes(q)
    );
  }, [customers, search]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'Customers.pdf',
        title: 'Customers',
        subtitle: `${filtered.length} records`,
        company,
        columns: [
          { header: 'Customer / Party', widthRatio: 2.0 },
          { header: 'Customer ID', widthRatio: 1.0 },
          { header: 'Mobile', widthRatio: 1.2 },
          { header: 'City', widthRatio: 1.1 },
          { header: 'GSTIN', widthRatio: 1.4 },
        ],
        rows: filtered.map((c) => [c.name, c.code, c.mobile || '—', c.city || '—', c.gstin || '—']),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <MasterHeader
        title="Customers"
        addLabel="Add customer"
        onAdd={onAdd}
        onPdf={exportPdf}
        pdfBusy={pdfBusy}
        search={search}
        onSearch={setSearch}
        placeholder="Search name, ID, mobile, city…"
        count={filtered.length}
      />

      <div className="sd-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">
            {customers.length === 0 ? 'No customers added yet. Click Add customer to create your first party.' : 'No matching customers found.'}
          </div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Customer / Party</th>
                  <th>Customer ID</th>
                  <th>Mobile</th>
                  <th>City</th>
                  <th>GSTIN</th>
                  <th style={{ width: '56px' }}></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => (
                  <tr key={c.id} className="sd-row-click" onClick={() => onOpenLedger(c.id)}>
                    <td className="font-semibold text-[#141e35]">{c.name}</td>
                    <td className="sd-tabular">{c.code}</td>
                    <td className="sd-tabular">{c.mobile || '—'}</td>
                    <td>{c.city || '—'}</td>
                    <td className="sd-tabular">{c.gstin || '—'}</td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => onEdit(c)}
                        aria-label={`Edit ${c.name}`}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#68758b] hover:bg-[#edf1f7] hover:text-[#141e35] cursor-pointer"
                      >
                        <Pencil size={15} />
                      </button>
                    </td>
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

export function StaffMasterPage({
  staff,
  company,
  locationScope,
  onAdd,
  onEdit,
}: {
  staff: StaffMember[];
  company: CompanyProfile;
  locationScope: LocationScope;
  onAdd: () => void;
  onEdit: (s: StaffMember) => void;
}) {
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return staff.filter((s) => {
      if (locationScope !== 'All locations' && s.location !== locationScope) return false;
      if (!q) return true;
      return (
        s.fullName.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q) ||
        s.designation.toLowerCase().includes(q) ||
        s.mobile.toLowerCase().includes(q)
      );
    });
  }, [staff, search, locationScope]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'Staff-master.pdf',
        title: 'Staff master',
        subtitle: `${locationScope} · ${filtered.length} records`,
        company,
        columns: [
          { header: 'Full name', widthRatio: 1.8 },
          { header: 'Staff ID', widthRatio: 0.9 },
          { header: 'Designation', widthRatio: 1.3 },
          { header: 'Location', widthRatio: 1.0 },
          { header: 'Mobile', widthRatio: 1.2 },
        ],
        rows: filtered.map((s) => [s.fullName, s.code, s.designation, s.location, s.mobile || '—']),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <MasterHeader
        title="Staff master"
        addLabel="Add staff member"
        onAdd={onAdd}
        onPdf={exportPdf}
        pdfBusy={pdfBusy}
        search={search}
        onSearch={setSearch}
        placeholder="Search name, ID, designation…"
        count={filtered.length}
      />

      <div className="sd-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">
            No staff members added for {locationScope.toLowerCase()}.
          </div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Full name</th>
                  <th>Staff ID</th>
                  <th>Designation</th>
                  <th>Location</th>
                  <th>Mobile</th>
                  <th style={{ width: '56px' }}></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => (
                  <tr key={s.id} className="sd-row-click" onClick={() => onEdit(s)}>
                    <td className="font-semibold text-[#141e35]">{s.fullName}</td>
                    <td className="sd-tabular">{s.code}</td>
                    <td>{s.designation}</td>
                    <td>{s.location}</td>
                    <td className="sd-tabular">{s.mobile || '—'}</td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => onEdit(s)}
                        aria-label={`Edit ${s.fullName}`}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#68758b] hover:bg-[#edf1f7] hover:text-[#141e35] cursor-pointer"
                      >
                        <Pencil size={15} />
                      </button>
                    </td>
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

export function ItemsPage({
  items,
  company,
  onAdd,
  onEdit,
}: {
  items: ItemMaster[];
  company: CompanyProfile;
  onAdd: () => void;
  onEdit: (it: ItemMaster) => void;
}) {
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        it.code.toLowerCase().includes(q) ||
        it.category.toLowerCase().includes(q) ||
        it.itemIdCode.toLowerCase().includes(q)
    );
  }, [items, search]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'Items.pdf',
        title: 'Items',
        subtitle: `${filtered.length} records`,
        company,
        columns: [
          { header: 'Item name', widthRatio: 2.0 },
          { header: 'Item code', widthRatio: 1.2 },
          { header: 'Category', widthRatio: 1.3 },
          { header: 'Billing method', widthRatio: 1.2 },
        ],
        rows: filtered.map((it) => [it.name, it.code, it.category || '—', it.defaultBillingMethod]),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <MasterHeader
        title="Items"
        addLabel="Add item"
        onAdd={onAdd}
        onPdf={exportPdf}
        pdfBusy={pdfBusy}
        search={search}
        onSearch={setSearch}
        placeholder="Search item name, code, category…"
        count={filtered.length}
      />

      <div className="sd-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">
            {items.length === 0 ? 'No items created yet. Add items before posting inwards or sales.' : 'No matching items found.'}
          </div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Item name</th>
                  <th>Item code</th>
                  <th>Category</th>
                  <th>Billing method</th>
                  <th style={{ width: '56px' }}></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((it) => (
                  <tr key={it.id} className="sd-row-click" onClick={() => onEdit(it)}>
                    <td className="font-semibold text-[#141e35]">{it.name}</td>
                    <td className="sd-tabular font-medium">
                      {it.code}
                      {it.codeLocked && <span className="ml-2 text-[11px] text-[#68758b]">(locked)</span>}
                    </td>
                    <td>{it.category || '—'}</td>
                    <td>{it.defaultBillingMethod}</td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => onEdit(it)}
                        aria-label={`Edit ${it.name}`}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#68758b] hover:bg-[#edf1f7] hover:text-[#141e35] cursor-pointer"
                      >
                        <Pencil size={15} />
                      </button>
                    </td>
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

export function PacketsPage({
  packets,
  company,
  onAdd,
  onEdit,
}: {
  packets: PacketPreset[];
  company: CompanyProfile;
  onAdd: () => void;
  onEdit: (p: PacketPreset) => void;
}) {
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return packets;
    return packets.filter(
      (p) => p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q)
    );
  }, [packets, search]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'Packets.pdf',
        title: 'Packets',
        subtitle: `${filtered.length} presets`,
        company,
        columns: [
          { header: 'Packet name', widthRatio: 2.2 },
          { header: 'Packet ID', widthRatio: 1.2 },
          { header: 'Weight per packet', align: 'right', widthRatio: 1.4 },
        ],
        rows: filtered.map((p) => [p.name, p.code, formatGrams(p.weightMg)]),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <MasterHeader
        title="Packets"
        addLabel="Add packet"
        onAdd={onAdd}
        onPdf={exportPdf}
        pdfBusy={pdfBusy}
        search={search}
        onSearch={setSearch}
        placeholder="Search packet name or ID…"
        count={filtered.length}
      />

      <div className="sd-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">
            {packets.length === 0 ? 'No packet presets yet. You can also enter packet weights manually on invoices.' : 'No matching packet presets found.'}
          </div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Packet name</th>
                  <th>Packet ID</th>
                  <th style={{ textAlign: 'right' }}>Weight per packet</th>
                  <th style={{ width: '56px' }}></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => (
                  <tr key={p.id} className="sd-row-click" onClick={() => onEdit(p)}>
                    <td className="font-semibold text-[#141e35]">{p.name}</td>
                    <td className="sd-tabular">{p.code}</td>
                    <td className="text-right sd-tabular font-medium text-[#141e35]">{formatGrams(p.weightMg)}</td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => onEdit(p)}
                        aria-label={`Edit ${p.name}`}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#68758b] hover:bg-[#edf1f7] hover:text-[#141e35] cursor-pointer"
                      >
                        <Pencil size={15} />
                      </button>
                    </td>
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
