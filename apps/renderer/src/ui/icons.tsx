const PATHS = {
  mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21',
  stop: 'M7 7h10v10H7z',
  send: 'M12 19V5M6 11l6-6 6 6',
  voice: 'M4 10v4h4l5 4V6L8 10H4ZM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11',
  voiceOff: 'M4 10v4h4l5 4V6L8 10H4ZM17 10l4 4M21 10l-4 4',
  sounds: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  chat: 'M4 5h16v11H9l-5 4V5Z',
  command: 'M4 7h16M4 12h10M4 17h7',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  check: 'M5 12.5 10 17 19 7',
  close: 'M6 6l12 12M18 6 6 18',
  activity: 'M12 4c4.8 0 8.5 2.6 8.500 6s-3.700 6-8.500 6-8.500-2.600-8.500-6 3.700-6 8.500-6ZM7.500 18.500h.01M4.500 21h.01',
  clock: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17ZM12 7.5V12l3 2',
  calculator: 'M6 3.5h12v17H6zM9 7.5h6M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01',
  globe: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17ZM3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17',
  card: 'M4 6h16v12H4zM7.5 10h9M7.5 14h5',
  computer: 'M4 5h16v11H4zM9 20h6M12 16v4',
  sparkle: 'M12 4l1.8 6.2L20 12l-6.2 1.8L12 20l-1.8-6.2L4 12l6.2-1.8Z',
  bookmark: 'M7 4h10v16l-5-4-5 4Z',
  shield: 'M12 3.5l7 2.5v5.5c0 4.3-2.9 7.6-7 9-4.1-1.400-7-4.700-7-9V6ZM9 12l2.200 2.200L15.200 10',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15ZM10 20.500h4',
  people: 'M9 4.500a3.200 3.200 0 1 1 0 6.400 3.200 3.200 0 0 1 0-6.400ZM3 19.500c0-3.500 2.600-5.500 6-5.500s6 2 6 5.500M16 5a3 3 0 0 1 0 5.700M17.500 14.300c2.200.7 3.500 2.500 3.500 5.200',
  ear: 'M7 10a5 5 0 0 1 10 0c0 3.500-3.500 4.500-3.500 7.500a3 3 0 0 1-5.500 1.700M9.700 10.300a2.300 2.300 0 0 1 4.600 0c0 1.500-1.500 1.900-1.900 3.200',
  mail: 'M4 6h16v12H4zM4.500 7l7.500 6 7.500-6',
  calendar: 'M4 6h16v14H4zM4 10.500h16M8.500 3.500V8M15.500 3.500V8',
  file: 'M6 3.500h8l4 4V20.500H6zM14 3.500v4h4M9 12h6M9 15.500h6',
  code: 'M8.500 7.500 4 12l4.500 4.500M15.500 7.500 20 12l-4.500 4.500M13.500 5l-3 14',
  eye: 'M2.500 12C5 7.500 8.300 5.500 12 5.500S19 7.500 21.500 12c-2.500 4.500-5.800 6.500-9.500 6.500S5 16.500 2.500 12ZM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z',
  sun: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8ZM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400',
  search: 'M10.500 4a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13ZM15.500 15.500 20 20',
  pen: 'M4 20l1-4.500L16 4.500l3.500 3.500-11 11ZM13.500 7l3.500 3.500',
  school: 'M12 5 2.500 9.500 12 14l9.500-4.500ZM6.500 11.500V16c3 2.700 8 2.700 11 0v-4.500',
  download: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
  shrink: 'M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM11 18h2',
  list: 'M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01',
  scale: 'M12 4v16M8 20h8M5 7h14M5 7l-2.500 6h5ZM19 7l-2.500 6h5Z',
  chart: 'M4 20h16M7 16v-5M12 16V6M17 16v-8',
  play: 'M8 5.500v13l10.500-6.500Z',
  pause: 'M8.500 6v12M15.500 6v12',
  next: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  reset: 'M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4 4v4h4',
} as const;

export type IconName = keyof typeof PATHS;

export const isIcon = (name: string | undefined): name is IconName => name !== undefined && Object.hasOwn(PATHS, name);

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
