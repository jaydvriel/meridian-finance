import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export interface PageBackButtonProps {
  /** Fallback route if there is no prior in-app history entry. */
  fallback?: string;
  /** Accessible label override. */
  ariaLabel?: string;
}

export function PageBackButton({
  fallback = '/',
  ariaLabel = 'Go back to previous page',
}: PageBackButtonProps) {
  const navigate = useNavigate();

  const handleBack = () => {
    if (window.history.length > 1) {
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
      title="Back"
    >
      <ArrowLeft size={17} />
    </button>
  );
}
