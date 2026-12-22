import { useEffect, useState, type FormEvent } from 'react';
import type { BillingMethod, Customer, ItemMaster, PacketPreset, PhysicalLocation, StaffMember } from '../../shared/types.ts';
import { mgToString } from '../../shared/exact.ts';
import { Modal } from './Modal.tsx';

export function CustomerDialog({
  open,
  onClose,
  initial,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  initial?: Customer | null;
  onSave: (payload: {
    id?: string;
    name: string;
    mobile: string;
    email: string;
    city: string;
    gstin: string;
    address: string;
    expectedVersion?: number;
  }) => Promise<Customer>;
}) {
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [city, setCity] = useState('');
  const [gstin, setGstin] = useState('');
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setName(initial?.name || '');
      setMobile(initial?.mobile || '');
      setEmail(initial?.email || '');
      setCity(initial?.city || '');
      setGstin(initial?.gstin || '');
      setAddress(initial?.address || '');
      setError('');
    }
  }, [open, initial]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Customer / Party name is required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        id: initial?.id,
        name: name.trim(),
        mobile: mobile.trim(),
        email: email.trim(),
        city: city.trim(),
        gstin: gstin.trim().toUpperCase(),
        address: address.trim(),
        expectedVersion: initial?.version,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save customer.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial ? 'Edit customer' : 'Add customer'}
      subtitle={initial ? initial.code : 'Same party list for sales, purchases, and settlements.'}
      zIndex={80}
      footer={
        <>
          <button type="button" onClick={onClose} className="sd-btn sd-btn-secondary">Cancel</button>
          <button type="submit" form="sd-cust-form" disabled={saving} className="sd-btn sd-btn-primary">
            {saving ? 'Saving…' : initial ? 'Save changes' : 'Add customer'}
          </button>
        </>
      }
    >
      <form id="sd-cust-form" onSubmit={submit} className="space-y-4">
        {error && <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">{error}</div>}
        <div>
          <label className="sd-label">Customer / Party name <span className="text-[#c82034]">*</span></label>
          <input className="sd-input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="sd-label">Mobile number</label>
            <input className="sd-input" type="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} />
          </div>
          <div>
            <label className="sd-label">Email</label>
            <input className="sd-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="sd-label">City</label>
            <input className="sd-input" value={city} onChange={(e) => setCity(e.target.value)} />
          </div>
          <div>
            <label className="sd-label">GSTIN</label>
            <input className="sd-input uppercase" value={gstin} onChange={(e) => setGstin(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="sd-label">Address</label>
          <textarea className="sd-input py-2.5 min-h-[76px]" value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
      </form>
    </Modal>
  );
}

export function StaffDialog({
  open,
  onClose,
  initial,
  defaultLocation,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  initial?: StaffMember | null;
  defaultLocation: PhysicalLocation;
  onSave: (payload: {
    id?: string;
    fullName: string;
    mobile: string;
    email: string;
    designation: string;
    location: PhysicalLocation;
    address: string;
    expectedVersion?: number;
  }) => Promise<StaffMember>;
}) {
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [designation, setDesignation] = useState('');
  const [location, setLocation] = useState<PhysicalLocation>(defaultLocation);
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setFullName(initial?.fullName || '');
      setMobile(initial?.mobile || '');
      setEmail(initial?.email || '');
      setDesignation(initial?.designation || '');
      setLocation(initial?.location || defaultLocation);
      setAddress(initial?.address || '');
      setError('');
    }
  }, [open, initial, defaultLocation]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !designation.trim()) {
      setError('Full name and designation are required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        id: initial?.id,
        fullName: fullName.trim(),
        mobile: mobile.trim(),
        email: email.trim(),
        designation: designation.trim(),
        location,
        address: address.trim(),
        expectedVersion: initial?.version,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save staff member.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial ? 'Edit staff member' : 'Add staff member'}
      subtitle="Staff directory records alone never grant login access."
      zIndex={80}
      footer={
        <>
          <button type="button" onClick={onClose} className="sd-btn sd-btn-secondary">Cancel</button>
          <button type="submit" form="sd-staff-form" disabled={saving} className="sd-btn sd-btn-primary">
            {saving ? 'Saving…' : initial ? 'Save changes' : 'Add staff member'}
          </button>
        </>
      }
    >
      <form id="sd-staff-form" onSubmit={submit} className="space-y-4">
        {error && <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">{error}</div>}
        <div>
          <label className="sd-label">Full name <span className="text-[#c82034]">*</span></label>
          <input className="sd-input" value={fullName} onChange={(e) => setFullName(e.target.value)} required autoFocus />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="sd-label">Mobile number</label>
            <input className="sd-input" type="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} />
          </div>
          <div>
            <label className="sd-label">Email</label>
            <input className="sd-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="sd-label">Designation <span className="text-[#c82034]">*</span></label>
            <input className="sd-input" value={designation} onChange={(e) => setDesignation(e.target.value)} required />
          </div>
          <div>
            <label className="sd-label">Location <span className="text-[#c82034]">*</span></label>
            <select className="sd-input" value={location} onChange={(e) => setLocation(e.target.value as PhysicalLocation)}>
              <option value="Showroom">Showroom</option>
              <option value="Warehouse">Warehouse</option>
            </select>
          </div>
        </div>
        <div>
          <label className="sd-label">Address</label>
          <textarea className="sd-input py-2.5 min-h-[76px]" value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
      </form>
    </Modal>
  );
}

export function ItemDialog({
  open,
  onClose,
  initial,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  initial?: ItemMaster | null;
  onSave: (payload: {
    id?: string;
    name: string;
    code: string;
    category: string;
    defaultBillingMethod: BillingMethod;
    expectedVersion?: number;
  }) => Promise<ItemMaster>;
}) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [category, setCategory] = useState('');
  const [method, setMethod] = useState<BillingMethod>('By weight');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setName(initial?.name || '');
      setCode(initial?.code || '');
      setCategory(initial?.category || '');
      setMethod(initial?.defaultBillingMethod || 'By weight');
      setError('');
    }
  }, [open, initial]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !code.trim()) {
      setError('Item name and item code are required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        id: initial?.id,
        name: name.trim(),
        code: code.trim().toUpperCase(),
        category: category.trim(),
        defaultBillingMethod: method,
        expectedVersion: initial?.version,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save item.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial ? 'Edit item' : 'Add item'}
      subtitle={initial?.codeLocked ? 'Item code is locked because it is used in posted transactions.' : 'Codes are normalized to uppercase (max 30 chars).'}
      zIndex={80}
      footer={
        <>
          <button type="button" onClick={onClose} className="sd-btn sd-btn-secondary">Cancel</button>
          <button type="submit" form="sd-item-form" disabled={saving} className="sd-btn sd-btn-primary">
            {saving ? 'Saving…' : initial ? 'Save changes' : 'Add item'}
          </button>
        </>
      }
    >
      <form id="sd-item-form" onSubmit={submit} className="space-y-4">
        {error && <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">{error}</div>}
        <div>
          <label className="sd-label">Item name <span className="text-[#c82034]">*</span></label>
          <input className="sd-input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="sd-label">Item code <span className="text-[#c82034]">*</span></label>
            <input
              className="sd-input uppercase"
              value={code}
              maxLength={30}
              disabled={Boolean(initial?.codeLocked)}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              required
            />
          </div>
          <div>
            <label className="sd-label">Category</label>
            <input className="sd-input" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="e.g. Stud, Bracelet, Earrings" />
          </div>
        </div>
        <div>
          <label className="sd-label">Default billing method</label>
          <select className="sd-input" value={method} onChange={(e) => setMethod(e.target.value as BillingMethod)}>
            <option value="By weight">By weight</option>
            <option value="Per piece">Per piece</option>
          </select>
        </div>
      </form>
    </Modal>
  );
}

export function PacketDialog({
  open,
  onClose,
  initial,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  initial?: PacketPreset | null;
  onSave: (payload: { id?: string; name: string; weightGrams: string; expectedVersion?: number }) => Promise<PacketPreset>;
}) {
  const [name, setName] = useState('');
  const [weight, setWeight] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setName(initial?.name || '');
      setWeight(initial ? mgToString(BigInt(initial.weightMg)) : '');
      setError('');
    }
  }, [open, initial]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !weight.trim()) {
      setError('Packet name and weight per packet are required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        id: initial?.id,
        name: name.trim(),
        weightGrams: weight.trim(),
        expectedVersion: initial?.version,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save packet preset.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial ? 'Edit packet' : 'Add packet'}
      subtitle="Changes preserve existing historical invoice deductions."
      zIndex={80}
      footer={
        <>
          <button type="button" onClick={onClose} className="sd-btn sd-btn-secondary">Cancel</button>
          <button type="submit" form="sd-pkt-form" disabled={saving} className="sd-btn sd-btn-primary">
            {saving ? 'Saving…' : initial ? 'Save changes' : 'Add packet'}
          </button>
        </>
      }
    >
      <form id="sd-pkt-form" onSubmit={submit} className="space-y-4">
        {error && <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">{error}</div>}
        <div>
          <label className="sd-label">Packet name <span className="text-[#c82034]">*</span></label>
          <input className="sd-input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </div>
        <div>
          <label className="sd-label">Weight per packet (g) <span className="text-[#c82034]">*</span></label>
          <input
            className="sd-input sd-tabular"
            inputMode="decimal"
            placeholder="0.180"
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            required
          />
        </div>
      </form>
    </Modal>
  );
}
