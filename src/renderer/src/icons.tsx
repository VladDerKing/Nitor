import type { ReactNode, SVGProps } from "react";

interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
    size?: number;
}

function Icon({ size = 16, children, ...rest }: IconProps & { children: ReactNode; }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            {...rest}
        >
            {children}
        </svg>
    );
}

export const IconGauge = (p: IconProps) => (
    <Icon {...p}><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></Icon>
);

export const IconUsers = (p: IconProps) => (
    <Icon {...p}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></Icon>
);

export const IconFilter = (p: IconProps) => (
    <Icon {...p}><path d="M3 6h18" /><path d="M7 12h10" /><path d="M10 18h4" /></Icon>
);

export const IconSettings = (p: IconProps) => (
    <Icon {...p}><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></Icon>
);

export const IconTerminal = (p: IconProps) => (
    <Icon {...p}><path d="m4 17 6-6-6-6" /><path d="M12 19h8" /></Icon>
);

export const IconPlay = (p: IconProps) => (
    <Icon {...p}><path d="M6 3l14 9-14 9V3z" fill="currentColor" stroke="none" /></Icon>
);

export const IconStop = (p: IconProps) => (
    <Icon {...p}><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" /></Icon>
);

export const IconZap = (p: IconProps) => (
    <Icon {...p}><path d="M13 2 4.09 12.97a1 1 0 0 0 .77 1.63h5.14L10 22l8.91-10.97a1 1 0 0 0-.77-1.63H13z" fill="currentColor" stroke="none" /></Icon>
);

export const IconCheck = (p: IconProps) => (
    <Icon {...p}><path d="M20 6 9 17l-5-5" /></Icon>
);

export const IconX = (p: IconProps) => (
    <Icon {...p}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></Icon>
);

export const IconAlert = (p: IconProps) => (
    <Icon {...p}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></Icon>
);

export const IconInfo = (p: IconProps) => (
    <Icon {...p}><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></Icon>
);

export const IconEye = (p: IconProps) => (
    <Icon {...p}><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0" /><circle cx="12" cy="12" r="3" /></Icon>
);

export const IconEyeOff = (p: IconProps) => (
    <Icon {...p}><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c4.76 0 8.6 3.22 9.94 6.65a1 1 0 0 1 0 .7 11.3 11.3 0 0 1-1.67 2.68" /><path d="M6.61 6.61A13.5 13.5 0 0 0 2.06 11.65a1 1 0 0 0 0 .7A10.75 10.75 0 0 0 12 19c1.5 0 2.9-.3 4.17-.83" /><path d="m2 2 20 20" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></Icon>
);

export const IconPlus = (p: IconProps) => (
    <Icon {...p}><path d="M5 12h14" /><path d="M12 5v14" /></Icon>
);

export const IconTrash = (p: IconProps) => (
    <Icon {...p}><path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></Icon>
);

export const IconGift = (p: IconProps) => (
    <Icon {...p}><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M12 8v13" /><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" /><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" /></Icon>
);

export const IconTarget = (p: IconProps) => (
    <Icon {...p}><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2" /></Icon>
);

export const IconInbox = (p: IconProps) => (
    <Icon {...p}><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /></Icon>
);

export const IconRefresh = (p: IconProps) => (
    <Icon {...p}><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" /></Icon>
);

export const IconCopy = (p: IconProps) => (
    <Icon {...p}><rect x="8" y="8" width="14" height="14" rx="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></Icon>
);

export const IconDownload = (p: IconProps) => (
    <Icon {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" /></Icon>
);

export const IconShield = (p: IconProps) => (
    <Icon {...p}><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /></Icon>
);

export const IconMinimize = (p: IconProps) => (
    <Icon {...p} strokeWidth={1.4}><path d="M5 12h14" /></Icon>
);

export const IconMaximize = (p: IconProps) => (
    <Icon {...p} strokeWidth={1.4}><rect x="5" y="5" width="14" height="14" rx="1.5" /></Icon>
);

export const IconRestore = (p: IconProps) => (
    <Icon {...p} strokeWidth={1.4}><rect x="8" y="3" width="13" height="13" rx="1.5" /><path d="M16 19.5A1.5 1.5 0 0 1 14.5 21H4.5A1.5 1.5 0 0 1 3 19.5v-10A1.5 1.5 0 0 1 4.5 8" /></Icon>
);

export const IconClose = (p: IconProps) => (
    <Icon {...p} strokeWidth={1.4}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></Icon>
);

export const IconStar = (p: IconProps) => (
    <Icon {...p}><path d="M12 2.5l2.95 5.98 6.6.96-4.77 4.65 1.12 6.57L12 17.56l-5.9 3.1 1.12-6.57L2.45 9.44l6.6-.96z" /></Icon>
);

/** Filled mark, so it reads as the GitHub logo rather than a line drawing. */
export const IconGitHub = (p: IconProps) => (
    <Icon {...p} fill="currentColor" stroke="none">
        <path d="M12 1.7a10.3 10.3 0 0 0-3.26 20.08c.52.1.71-.22.71-.44v-1.56c-2.86.62-3.47-1.38-3.47-1.38-.47-1.19-1.14-1.51-1.14-1.51-.93-.64.07-.63.07-.63 1.03.07 1.57 1.06 1.57 1.06.92 1.57 2.4 1.12 2.99.86.09-.67.36-1.13.65-1.39-2.29-.26-4.69-1.14-4.69-5.08 0-1.12.4-2.04 1.06-2.76-.11-.26-.46-1.3.1-2.72 0 0 .86-.27 2.82 1.05a9.84 9.84 0 0 1 5.14 0c1.96-1.32 2.82-1.05 2.82-1.05.56 1.42.21 2.46.1 2.72.66.72 1.06 1.64 1.06 2.76 0 3.95-2.4 4.82-4.7 5.07.37.32.7.94.7 1.9v2.82c0 .22.19.55.72.44A10.3 10.3 0 0 0 12 1.7z" />
    </Icon>
);
