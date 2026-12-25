import { BRAND } from '@/lib/brand';

export function BrandLogo({ className = '' }: { className?: string }) {
  return <img className={`brand-logo ${className}`} src={BRAND.logo} width={32} height={32} alt="" aria-hidden="true" />;
}
