import { Calendar } from 'lucide-react';
import { formatBusinessDate, getMonthStartIST, getTodayIST, getYesterdayIST } from '../../shared/exact.ts';

export function DateSelector({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (date: string) => void;
  label?: string;
}) {
  const today = getTodayIST();
  const yesterday = getYesterdayIST();

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      {label && <span className="text-[13px] text-[#68758b] mr-1">{label}</span>}
      <div className="inline-flex items-center bg-white border border-[#e3e8f0] rounded-lg p-0.5 h-[41px]">
        <button
          type="button"
          onClick={() => onChange(today)}
          className={`px-2.5 h-full rounded-[6px] text-[13px] font-medium cursor-pointer transition-colors ${
            value === today ? 'bg-[#eaf1ff] text-[#215df3]' : 'text-[#455269] hover:bg-[#f6f8fc]'
          }`}
        >
          Today
        </button>
        <button
          type="button"
          onClick={() => onChange(yesterday)}
          className={`px-2.5 h-full rounded-[6px] text-[13px] font-medium cursor-pointer transition-colors ${
            value === yesterday ? 'bg-[#eaf1ff] text-[#215df3]' : 'text-[#455269] hover:bg-[#f6f8fc]'
          }`}
        >
          Yesterday
        </button>
        <label className="relative inline-flex items-center gap-1.5 px-2.5 h-full rounded-[6px] text-[13px] font-medium text-[#455269] hover:bg-[#f6f8fc] cursor-pointer">
          <Calendar size={14} className="text-[#68758b]" />
          <span className="hidden sm:inline sd-tabular">{formatBusinessDate(value)}</span>
          <input
            type="date"
            aria-label="Choose a date"
            value={value}
            onChange={(e) => {
              if (e.target.value) onChange(e.target.value);
            }}
            className="absolute inset-0 opacity-0 cursor-pointer"
          />
        </label>
      </div>
    </div>
  );
}

export function DateRangeSelector({
  fromDate,
  toDate,
  onChange,
}: {
  fromDate: string;
  toDate: string;
  onChange: (from: string, to: string) => void;
}) {
  const today = getTodayIST();
  const monthStart = getMonthStartIST(today);
  const isThisMonth = fromDate === monthStart && toDate === today;

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <div className="inline-flex items-center gap-1.5 bg-white border border-[#e3e8f0] rounded-lg px-2.5 h-[41px]">
        <span className="text-[12px] font-medium text-[#68758b]">From</span>
        <input
          type="date"
          aria-label="From date"
          value={fromDate}
          max={toDate}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            onChange(v, v > toDate ? v : toDate);
          }}
          className="text-[13px] text-[#141e35] font-medium bg-transparent focus:outline-none sd-tabular"
        />
      </div>
      <div className="inline-flex items-center gap-1.5 bg-white border border-[#e3e8f0] rounded-lg px-2.5 h-[41px]">
        <span className="text-[12px] font-medium text-[#68758b]">To</span>
        <input
          type="date"
          aria-label="To date"
          value={toDate}
          min={fromDate}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            onChange(v < fromDate ? v : fromDate, v);
          }}
          className="text-[13px] text-[#141e35] font-medium bg-transparent focus:outline-none sd-tabular"
        />
      </div>
      <button
        type="button"
        onClick={() => onChange(monthStart, today)}
        className={`sd-btn ${isThisMonth ? 'bg-[#eaf1ff] text-[#215df3] border border-[#c8d9ff]' : 'sd-btn-secondary'}`}
      >
        This month
      </button>
    </div>
  );
}
