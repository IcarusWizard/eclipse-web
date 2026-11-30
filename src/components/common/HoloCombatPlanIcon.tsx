import React from 'react';

interface HoloCombatPlanIconProps {
  className?: string;
  hasConflict?: boolean;
}

/**
 * Monochrome Lucide-style ring-bound checklist + clock icon using `currentColor`
 * so it sits cleanly alongside sibling `lucide-react` toolbar icons.
 */
export const HoloCombatPlanIcon: React.FC<HoloCombatPlanIconProps> = ({
  className = 'w-4 h-4',
}) => {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
      data-testid="holo-combat-plan-icon"
      className={className}
      aria-hidden="true"
    >
      {/* Notebook outline broken around left rings & bottom-right clock */}
      <path d="M5 4.8A2 2 0 0 1 7 3h10a2 2 0 0 1 2 2v6.5" />
      <path d="M5 8.6v2.1" />
      <path d="M5 14.3v2.1" />
      <path d="M5 19.6A1.4 1.4 0 0 0 6.4 21H12" />

      {/* Three left binder rings (open loop paths, no solid fill) */}
      <rect x="2.5" y="5.1" width="4" height="2.4" rx="1.2" />
      <rect x="2.5" y="10.8" width="4" height="2.4" rx="1.2" />
      <rect x="2.5" y="16.5" width="4" height="2.4" rx="1.2" />

      {/* Checklist rows */}
      <path d="m9 7.5 1.3 1.3L12.5 6.4" />
      <path d="M14.5 7.7h2" />
      <path d="m9 12.1 1.3 1.3 2.2-2.4" />
      <path d="M14.5 12.3h1.5" />
      <path d="m9 16.7 1.3 1.3 1.8-2" />

      {/* Bottom-right clock badge */}
      <circle cx="17.5" cy="17.5" r="4.5" />
      <path d="M17.5 15.5v2.1l1.5.9" />
    </svg>
  );
};
