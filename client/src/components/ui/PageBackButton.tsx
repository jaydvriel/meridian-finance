import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export interface PageBackButtonProps {
  /** Fallback route if there is no prior in-app history entry. */
  fallback?: string;
  /** Accessible label override. */
  ariaLabel?: string;
  /** Tooltip / title override. */
  title?: string;
}

export function PageBackButton({
  fallback = '/',
  ariaLabel = 'Go back to previous page',
  title = 'Back',
}: PageBackButtonProps) {
  const navigate = useNavigate();

  const handleBack = () => {
    const idx =
      typeof window !== 'undefined'
        ? (window.history.state as { idx?: number } | null)?.idx
        : undefined;
    if (typeof idx === 'number' && idx > 0) {
      navigate(-1);
    } else {
      navigate(fallback);
    }
  };

  return (
    <button
      type="button"
      className="page-back-btn"
      onClick={handleBack}
      aria-label={ariaLabel}
      title={title}
    >
      <ArrowLeft size={17} />
    </button>
  );
}
