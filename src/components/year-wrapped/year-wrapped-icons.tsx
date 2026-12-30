import type { HonorIconKey } from "@/lib/year-wrapped-honors";

export function HonorIcon({ icon }: { icon: HonorIconKey }) {
  if (icon === "moon") {
    return (
      <svg
        className="honor-svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M20.5 14.4A8.5 8.5 0 0 1 9.6 3.5 8.5 8.5 0 1 0 20.5 14.4Z" />
      </svg>
    );
  }
  if (icon === "clock") {
    return (
      <svg
        className="honor-svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3.2 2" />
      </svg>
    );
  }
  if (icon === "calendar") {
    return (
      <svg
        className="honor-svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <rect x="3" y="5" width="18" height="16" rx="3" />
        <path d="M3 10h18M8 3v4M16 3v4" />
      </svg>
    );
  }
  if (icon === "target") {
    return (
      <svg
        className="honor-svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="3.5" />
        <path d="M12 1v4M12 19v4M1 12h4M19 12h4" />
      </svg>
    );
  }
  if (icon === "flame") {
    return (
      <svg
        className="honor-svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M12 22c4.2 0 7-2.8 7-6.7 0-2.8-1.5-4.7-3.8-6.2-.8 1.5-1.7 2.3-2.7 2.6.3-2.7-.7-5-3.2-7.2-.4 2.5-1.7 4.1-3.2 5.6C4.7 11.5 5 13.5 5 15.3 5 19.2 7.8 22 12 22Z" />
      </svg>
    );
  }
  return (
    <svg
      className="honor-svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="9" r="5" />
      <path d="M8.5 13.5 7 21l5-2.8L17 21l-1.5-7.5" />
    </svg>
  );
}

export function ShuttlecockIcon() {
  return (
    <svg
      className="shuttle-svg"
      viewBox="0 0 88 88"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g transform="rotate(-18 44 45)">
        <path
          d="M20 20C26 9 35 6 44 6C53 6 62 9 68 20L50 49H38L20 20Z"
          fill="rgba(245,240,230,.08)"
          stroke="#F5F0E6"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M28 16L40 47M35 11L42 47M44 8V47M53 11L46 47M60 16L48 47"
          stroke="#F5A524"
          strokeWidth="1.15"
          strokeLinecap="round"
          opacity=".9"
        />
        <path d="M38 48H50" stroke="#F5A524" strokeWidth="2" />
        <path
          d="M37 49C37 46.6 40 45 44 45C48 45 51 46.6 51 49V57C51 64 48 69 44 69C40 69 37 64 37 57V49Z"
          fill="#F5A524"
        />
        <path
          d="M41 53C41 51.5 42 50.6 44 50.6C46 50.6 47 51.5 47 53V58C47 61 46 62.6 44 62.6C42 62.6 41 61 41 58V53Z"
          fill="#FFE4B5"
          opacity=".78"
        />
      </g>
    </svg>
  );
}
