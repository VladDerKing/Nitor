import { useState } from "react";

import { api, type AppPrefs, type CaptchaProvider, type NitorConfig, type PaidFallbackProvider, type Presence } from "../api";
import { Field, Section, Toggle, useToast } from "../components";
import { IconCopy, IconGitHub, IconStar } from "../icons";
import { PROJECT } from "../meta";

const PRESENCES: { value: Presence; label: string; }[] = [
    { value: "invisible", label: "Invisible" },
    { value: "online", label: "Online" },
    { value: "idle", label: "Idle" },
    { value: "dnd", label: "Do not disturb" },
];

const CAPTCHA_PROVIDERS: { value: CaptchaProvider; label: string; }[] = [
    { value: "auto", label: "Auto — chain built-in, NopeCHA, harvester, paid fallback" },
    { value: "nitor", label: "Built-in (no API key)" },
    { value: "nopecha", label: "NopeCHA (free tier available)" },
    { value: "harvester", label: "CaptchaHarvester" },
    { value: "capsolver", label: "CapSolver" },
    { value: "2captcha", label: "2Captcha" },
    { value: "anticaptcha", label: "Anti-Captcha" },
    { value: "capmonster", label: "CapMonster" },
];

const PAID_FALLBACKS: { value: PaidFallbackProvider; label: string; }[] = [
    { value: "", label: "None — never pay" },
    { value: "nopecha", label: "NopeCHA (uses NopeCHA key)" },
    { value: "capsolver", label: "CapSolver (uses API key)" },
    { value: "2captcha", label: "2Captcha (uses API key)" },
    { value: "anticaptcha", label: "Anti-Captcha (uses API key)" },
    { value: "capmonster", label: "CapMonster (uses API key)" },
];

const WEBHOOK_HOSTS = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];

function webhookError(raw: string) {
    if (!raw.trim()) return undefined;

    try {
        const url = new URL(raw.trim());
        if (url.protocol !== "https:") return "Must start with https://";
        if (!WEBHOOK_HOSTS.includes(url.hostname)) return "Not a Discord host";
        if (!url.pathname.startsWith("/api/webhooks/")) return "Not a webhook path";
        return undefined;
    } catch {
        return "Not a valid URL";
    }
}

/** Keeps a cleared number field usable: an empty box reads 0 rather than NaN. */
function toNumber(raw: string, fallback: number) {
    if (raw.trim() === "") return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

export function Settings({
    config,
    prefs,
    onChange,
    onPrefs,
}: {
    config: NitorConfig;
    prefs: AppPrefs;
    onChange: (next: NitorConfig) => void;
    onPrefs: (next: AppPrefs) => void;
}) {
    const toast = useToast();
    const [testing, setTesting] = useState(false);
    const hookError = webhookError(config.webhook);
    const forwardError = webhookError(config.forwardWebhook);

    async function sendTestForward() {
        setTesting(true);
        try {
            const result = await api.testForwardWebhook(config.forwardWebhook);
            if (result.ok) {
                toast("success", "Test link posted", "Check the relay channel, and that the receiving client saw it.");
            } else {
                toast("error", "Test failed", result.error);
            }
        } finally {
            setTesting(false);
        }
    }

    return (
        <div className="view">
            <Section title="Running">
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <Toggle
                        label="Check the code before redeeming"
                        hint="Looks the gift up first and skips dead or used-up codes. Costs one extra request, so it is marginally slower."
                        checked={config.verifyBeforeRedeem}
                        onChange={next => onChange({ ...config, verifyBeforeRedeem: next })}
                    />

                    <div className="form-grid">
                        <Field
                            label="Delay between redeems"
                            hint="Milliseconds. The first redeem of a run is always immediate. 0 disables the wait."
                        >
                            <input
                                className="input"
                                type="number"
                                min={0}
                                max={60000}
                                step={100}
                                value={config.redeemDelayMs}
                                onChange={event =>
                                    onChange({
                                        ...config,
                                        redeemDelayMs: Math.min(60000, Math.max(0, toNumber(event.target.value, 0))),
                                    })}
                            />
                        </Field>

                        <Field
                            label="Queue size"
                            hint="Codes allowed to wait at once. Extras are dropped instead of piling up."
                        >
                            <input
                                className="input"
                                type="number"
                                min={1}
                                max={500}
                                value={config.maxQueueSize}
                                onChange={event =>
                                    onChange({
                                        ...config,
                                        maxQueueSize: Math.min(500, Math.max(1, toNumber(event.target.value, 50))),
                                    })}
                            />
                        </Field>
                    </div>
                </div>
            </Section>

            <Section title="Connection">
                <div className="form-grid">
                    <Field
                        label="Detector presence"
                        hint="How detector accounts appear to other people while connected."
                    >
                        <select
                            className="select"
                            value={config.presence}
                            onChange={event =>
                                onChange({ ...config, presence: event.target.value as Presence })}
                        >
                            {PRESENCES.map(option => (
                                <option key={option.value} value={option.value}>
                                    {option.label}
                                </option>
                            ))}
                        </select>
                    </Field>

                    <Field
                        label="Client build number"
                        hint="Sent in the client fingerprint. Raise it if Discord starts rejecting the handshake."
                    >
                        <input
                            className="input input--mono"
                            type="number"
                            min={1}
                            value={config.clientBuildNumber}
                            onChange={event =>
                                onChange({
                                    ...config,
                                    clientBuildNumber: Math.max(1, toNumber(event.target.value, 346291)),
                                })}
                        />
                    </Field>
                </div>
            </Section>

            <Section title="Webhook">
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <Field
                        label="Discord webhook URL"
                        hint="Optional. Posts an embed for every redeem attempt. Leave empty to send nothing."
                        error={hookError}
                    >
                        <input
                            className={`input input--mono${hookError ? " input--invalid" : ""}`}
                            value={config.webhook}
                            placeholder="https://discord.com/api/webhooks/..."
                            spellCheck={false}
                            autoComplete="off"
                            onChange={event => onChange({ ...config, webhook: event.target.value })}
                        />
                    </Field>

                    <Field
                        label="Forward gift codes webhook"
                        hint="Optional. Re-posts every detected gift link (https://discord.gift/CODE) as a plain message, so another client watching that channel can redeem it. Useful when the local redeemer keeps hitting captcha and your main account can claim through its own plugin instead."
                        error={forwardError}
                    >
                        <input
                            className={`input input--mono${forwardError ? " input--invalid" : ""}`}
                            value={config.forwardWebhook}
                            placeholder="https://discord.com/api/webhooks/..."
                            spellCheck={false}
                            autoComplete="off"
                            onChange={event => onChange({ ...config, forwardWebhook: event.target.value })}
                        />
                    </Field>

                    <div>
                        <button
                            type="button"
                            className="btn btn--sm"
                            disabled={testing || !config.forwardWebhook.trim() || forwardError !== undefined}
                            onClick={() => void sendTestForward()}
                        >
                            {testing ? "Sending" : "Send test link"}
                        </button>
                    </div>

                    <Toggle
                        label="Forward only, skip local redeem"
                        hint="With the forward webhook set, do not redeem on local redeemer accounts. Leave this off to forward and still race the local pool."
                        checked={config.forwardOnly}
                        onChange={next => onChange({ ...config, forwardOnly: next })}
                    />
                </div>
            </Section>

            <Section title="Captcha">
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div className="form-grid">
                        <Field
                            label="Solver"
                            hint={config.captcha.provider === "auto"
                                ? "Chains the solvers: built-in window → NopeCHA → harvester → paid fallback. Each layer is used only if its credentials are set. Paid fallback is opt-in."
                                : config.captcha.provider === "nitor"
                                    ? "Solves captchas in a browser window. May need manual clicks if hCaptcha shows a visual challenge."
                                    : config.captcha.provider === "nopecha"
                                        ? "Sends the challenge to NopeCHA's API. Free tier is limited; a paid key removes the ceiling."
                                        : config.captcha.provider === "harvester"
                                            ? "Fetches tokens from a running CaptchaHarvester instance. Free, but needs a browser window open somewhere."
                                            : "2Captcha, Anti-Captcha and CapMonster take small top-ups. CapSolver needs a larger first deposit."}
                        >
                            <select
                                className="select"
                                value={config.captcha.provider}
                                onChange={event =>
                                    onChange({
                                        ...config,
                                        captcha: { ...config.captcha, provider: event.target.value as CaptchaProvider },
                                    })}
                            >
                                {CAPTCHA_PROVIDERS.map(option => (
                                    <option key={option.value} value={option.value}>
                                        {option.label}
                                    </option>
                                ))}
                            </select>
                        </Field>

                        <Field
                            label="Solve attempts per join"
                            hint="A solved captcha can itself be challenged again. This caps the retries before the join is given up."
                        >
                            <input
                                className="input"
                                type="number"
                                min={1}
                                max={5}
                                value={config.captcha.maxAttempts}
                                onChange={event =>
                                    onChange({
                                        ...config,
                                        captcha: {
                                            ...config.captcha,
                                            maxAttempts: Math.min(5, Math.max(1, toNumber(event.target.value, 2))),
                                        },
                                    })}
                            />
                        </Field>
                    </div>

                    {(config.captcha.provider === "nopecha" || config.captcha.provider === "auto") && (
                        <Field
                            label="NopeCHA key"
                            hint="Get a free key at nopecha.com. Free tier is rate-limited; a paid plan removes the ceiling. Used by the nopecha provider and by auto."
                        >
                            <input
                                className="input input--mono"
                                type="password"
                                value={config.captcha.nopechaKey}
                                placeholder="NopeCHA API key"
                                spellCheck={false}
                                autoComplete="off"
                                onChange={event =>
                                    onChange({ ...config, captcha: { ...config.captcha, nopechaKey: event.target.value } })}
                            />
                        </Field>
                    )}

                    {config.captcha.provider !== "auto" && config.captcha.provider !== "nitor" && config.captcha.provider !== "nopecha" && config.captcha.provider !== "harvester" && (
                        <Field
                            label="API key"
                            hint="Used on the Discover page when a detector hits Discord's hCaptcha while joining. Fresh accounts almost always do. Leave empty to skip captcha-blocked servers."
                        >
                            <input
                                className="input input--mono"
                                type="password"
                                value={config.captcha.apiKey}
                                placeholder="API key"
                                spellCheck={false}
                                autoComplete="off"
                                onChange={event =>
                                    onChange({ ...config, captcha: { ...config.captcha, apiKey: event.target.value } })}
                            />
                        </Field>
                    )}

                    {(config.captcha.provider === "harvester" || config.captcha.provider === "auto") && (
                        <Field
                            label="Harvester URL"
                            hint="Address of a running CaptchaHarvester instance with discord.com as the target domain. Start the harvester first, then paste the URL here."
                        >
                            <input
                                className="input input--mono"
                                value={config.captcha.harvesterUrl}
                                placeholder="http://127.0.0.1:5000"
                                spellCheck={false}
                                autoComplete="off"
                                onChange={event =>
                                    onChange({ ...config, captcha: { ...config.captcha, harvesterUrl: event.target.value } })}
                            />
                        </Field>
                    )}

                    {(config.captcha.provider === "nitor" || config.captcha.provider === "auto") && (
                        <Field
                            label="Solver extension folder (no API key)"
                            hint="Path to an unpacked captcha-solver extension (hektCaptcha, NopeCHA, etc.). It solves inside the window with no API key. Point it at the unpacked folder, e.g. %LOCALAPPDATA%\\Google\\Chrome\\User Data\\Default\\Extensions\\<id>\\<version>. Packed .crx is not supported."
                        >
                            <input
                                className="input input--mono"
                                value={config.captcha.extensionPath}
                                placeholder="C:\\path\\to\\unpacked-extension"
                                spellCheck={false}
                                autoComplete="off"
                                onChange={event =>
                                    onChange({ ...config, captcha: { ...config.captcha, extensionPath: event.target.value } })}
                            />
                        </Field>
                    )}

                    {config.captcha.provider === "auto" && (
                        <>
                            <Field
                                label="Paid fallback (optional)"
                                hint="Auto normally never costs money. Pick a paid provider here and fill its key below to let auto fall through to it when the free layers all fail."
                            >
                                <select
                                    className="select"
                                    value={config.captcha.paidFallback}
                                    onChange={event =>
                                        onChange({
                                            ...config,
                                            captcha: { ...config.captcha, paidFallback: event.target.value as PaidFallbackProvider },
                                        })}
                                >
                                    {PAID_FALLBACKS.map(option => (
                                        <option key={option.value} value={option.value}>
                                            {option.label}
                                        </option>
                                    ))}
                                </select>
                            </Field>

                            {config.captcha.paidFallback !== "" && config.captcha.paidFallback !== "nopecha" && (
                                <Field
                                    label="Paid fallback API key"
                                    hint="Used only when auto gives up on the free layers. Leave the NopeCHA key field filled if you also want NopeCHA in the chain."
                                >
                                    <input
                                        className="input input--mono"
                                        type="password"
                                        value={config.captcha.apiKey}
                                        placeholder="API key"
                                        spellCheck={false}
                                        autoComplete="off"
                                        onChange={event =>
                                            onChange({ ...config, captcha: { ...config.captcha, apiKey: event.target.value } })}
                                    />
                                </Field>
                            )}
                        </>
                    )}
                </div>
            </Section>

            <Section title="Application">
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <Toggle
                        label="Keep running in the tray when the window is closed"
                        hint="Off means closing the window quits Nitor and ends the run."
                        checked={prefs.minimizeToTray}
                        onChange={next => onPrefs({ ...prefs, minimizeToTray: next })}
                    />
                    <Toggle
                        label="Desktop notification on a claim"
                        checked={prefs.notifyOnClaim}
                        onChange={next => onPrefs({ ...prefs, notifyOnClaim: next })}
                    />
                    <Toggle
                        label="Sound on a claim"
                        checked={prefs.soundOnClaim}
                        onChange={next => onPrefs({ ...prefs, soundOnClaim: next })}
                    />
                    <Toggle
                        label="Start sniping when Nitor launches"
                        hint="Connects every detector as soon as the app opens."
                        checked={prefs.autoStartSniping}
                        onChange={next => onPrefs({ ...prefs, autoStartSniping: next })}
                    />
                </div>
            </Section>

            <Section title="About">
                <div className="about">
                    <div className="about__head">
                        <span className="about__name">{PROJECT.name}</span>
                        <span className="about__license">{PROJECT.license}</span>
                    </div>

                    <p className="about__blurb">
                        Open source and free of charge. Published for educational and research use only —
                        studying Discord's gateway, rate limits and bot detection. Not for commercial use
                        or resale.
                    </p>

                    <dl className="about__rows">
                        <div className="about__row">
                            <dt>Founder</dt>
                            <dd>{PROJECT.founder}</dd>
                        </div>
                        <div className="about__row">
                            <dt>Discord</dt>
                            <dd>
                                <code>{PROJECT.discord}</code>
                                <button
                                    type="button"
                                    className="btn btn--ghost btn--icon btn--sm"
                                    title="Copy Discord handle"
                                    aria-label="Copy Discord handle"
                                    onClick={() => {
                                        void navigator.clipboard.writeText(PROJECT.discord);
                                        toast("success", "Copied", PROJECT.discord);
                                    }}
                                >
                                    <IconCopy size={13} />
                                </button>
                            </dd>
                        </div>
                    </dl>

                    <div className="about__actions">
                        <button
                            type="button"
                            className="btn btn--star"
                            onClick={() => void api.openExternal(PROJECT.repo)}
                        >
                            <IconStar size={14} />
                            Star on GitHub
                        </button>
                        <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() => void api.openExternal(PROJECT.repo)}
                        >
                            <IconGitHub size={14} />
                            View source
                        </button>
                        <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() => void api.openExternal(PROJECT.repoIssues)}
                        >
                            Report a bug
                        </button>
                    </div>
                </div>
            </Section>
        </div>
    );
}
