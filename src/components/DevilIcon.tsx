interface DevilIconProps {
  className?: string;
}

export function DevilIcon({ className = 'w-4 h-4' }: DevilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Stylized devil horns */}
      <path d="M7 8.5C5.2 6.8 4.6 4.4 5.5 2.5C7.2 3.3 8.6 4.7 9.4 6.6" />
      <path d="M17 8.5C18.8 6.8 19.4 4.4 18.5 2.5C16.8 3.3 15.4 4.7 14.6 6.6" />
      {/* Pointed face / chin silhouette */}
      <path d="M6.5 9.2C5.9 10.6 5.8 12.2 6.2 13.7C7.1 17.2 9.8 19.8 12 20.6C14.2 19.8 16.9 17.2 17.8 13.7C18.2 12.2 18.1 10.6 17.5 9.2C15.9 7.6 14 7 12 7C10 7 8.1 7.6 6.5 9.2Z" />
      {/* Mischievous slanted brows / eyes */}
      <path d="M8.8 11.4L10.6 12.2" />
      <path d="M15.2 11.4L13.4 12.2" />
      {/* Cheeky grin */}
      <path d="M9.4 15.3C10.8 16.4 13.2 16.4 14.6 15.3" />
    </svg>
  );
}
