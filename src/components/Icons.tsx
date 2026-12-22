import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ArrowUpRight,
  BanknoteArrowDown,
  BanknoteArrowUp,
  BookUser,
  Boxes,
  Building2,
  ChartColumnBig,
  ChartSpline,
  Coins,
  ContactRound,
  Database,
  FileChartColumn,
  FileText,
  HandCoins,
  History,
  Keyboard,
  Layers,
  LayoutDashboard,
  Package,
  PackagePlus,
  ReceiptIndianRupee,
  ReceiptText,
  Settings,
  ShoppingBag,
  UserRoundCog,
  UserRoundPlus,
  Users,
  Wallet,
  WalletCards,
  type LucideProps,
} from 'lucide-react';
import type { ComponentType } from 'react';

const ICON_MAP: Record<string, ComponentType<LucideProps>> = {
  LayoutDashboard,
  ArrowDownToLine,
  ArrowUpFromLine,
  Wallet,
  Boxes,
  Users,
  ContactRound,
  Package,
  Layers,
  BookUser,
  Coins,
  WalletCards,
  ChartColumnBig,
  Keyboard,
  Settings,
  FileText,
  FileChartColumn,
  ChartSpline,
  ReceiptText,
  Building2,
  Database,
  UserRoundCog,
  History,
  ShoppingBag,
  PackagePlus,
  BanknoteArrowDown,
  BanknoteArrowUp,
  UserRoundPlus,
  HandCoins,
  ReceiptIndianRupee,
  ArrowUpRight,
};

export function AppIcon({
  name,
  size = 19,
  strokeWidth = 1.75,
  className,
}: {
  name: string;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const Icon = ICON_MAP[name] || FileText;
  return <Icon size={size} strokeWidth={strokeWidth} className={className} aria-hidden="true" />;
}
