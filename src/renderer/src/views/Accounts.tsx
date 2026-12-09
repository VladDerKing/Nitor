import { useState, type ReactNode } from "react";

import { api, type AccountConfig, type NitorConfig, type SelfUser } from "../api";
import { Banner, Empty, Section, useToast } from "../components";
import {
    IconCheck,
    IconDownload,
    IconEye,
    IconEyeOff,
    IconPlus,
    IconRefresh,
    IconShield,
    IconTarget,
    IconTrash,
    IconUsers,
} from "../icons";

type Check =
    | { state: "checking"; }
    | { state: "ok"; user: SelfUser; }
    | { state: "bad"; error: string; };

function newId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `acct-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function AccountRow({
    account,
    check,
    onPatch,
    onRemove,
    onValidate,
}: {
    account: AccountConfig;
    check?: Check;
    onPatch: (patch: Partial<AccountConfig>) => void;
    onRemove: () => void;
    onValidate: () => void;
}) {
    const [revealed, setRevealed] = useState(false);
    const user = check?.state === "ok" ? check.user : null;
    const initial = (user?.username ?? account.label ?? "?").charAt(0).toUpperCase();

    return (
        <div className="account">
            <div className="account__top">
                {user?.avatarUrl
                    ? <img className="account__avatar" src={user.avatarUrl} alt="" />
                    : <span className="account__avatar">{initial}</span>}

                <div className="account__who">
                    <input
                        className="input"
                        value={account.label}
                        placeholder="Label"
                        maxLength={40}
                        onChange={event => onPatch({ label: event.target.value })}
                    />
                </div>

                <button
                    type="button"
                    className="btn btn--icon btn--ghost"
                    title="Remove account"
                    aria-label="Remove account"
                    onClick={onRemove}
                >
                    <IconTrash size={14} />
                </button>
            </div>

            <div className="token-row">
                <input
                    className="input input--mono"
                    type={revealed ? "text" : "password"}
                    value={account.token}
                    placeholder="Account token"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={event => onPatch({ token: event.target.value.trim() })}
                />
                <button
                    type="button"
                    className="btn btn--icon"
                    title={revealed ? "Hide token" : "Show token"}
                    aria-label={revealed ? "Hide token" : "Show token"}
                    onClick={() => setRevealed(current => !current)}
                >
                    {revealed ? <IconEyeOff size={14} /> : <IconEye size={14} />}
                </button>
                <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!account.token || check?.state === "checking"}
                    onClick={onValidate}
                >
                    {check?.state === "checking" ? <IconRefresh size={13} /> : null}
                    {check?.state === "checking" ? "Checking" : "Check"}
                </button>
            </div>

            <div className="token-row">
                <input
                    className="input input--mono"
                    value={account.proxy}
                    placeholder="Proxy (optional) — host:port or http://user:pass@host:port"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={event => onPatch({ proxy: event.target.value.trim() })}
                />
            </div>

            {check?.state === "ok" && (
                <span className="account__verified">
                    <IconCheck size={12} />
                    {check.user.globalName
                        ? `${check.user.globalName} (@${check.user.username})`
                        : `@${check.user.username}`}
                </span>
            )}
            {check?.state === "bad" && <span className="account__error">{check.error}</span>}
            {!check && account.token && <span className="account__unverified">Not checked yet</span>}
        </div>
    );
}

function AccountList({
    accounts,
    checks,
    emptyIcon,
    emptyTitle,
    emptyHint,
    onChange,
    onValidate,
}: {
    accounts: AccountConfig[];
    checks: Record<string, Check>;
    emptyIcon: ReactNode;
    emptyTitle: string;
    emptyHint: string;
    onChange: (next: AccountConfig[]) => void;
    onValidate: (account: AccountConfig) => void;
}) {
    return (
        <div className="card">
            {accounts.length === 0 ? (
                <Empty icon={emptyIcon} title={emptyTitle} hint={emptyHint} />
            ) : (
                accounts.map(account => (
                    <AccountRow
                        key={account.id}
                        account={account}
                        check={checks[account.id]}
                        onPatch={patch =>
                            onChange(accounts.map(entry =>
                                entry.id === account.id ? { ...entry, ...patch } : entry))}
                        onRemove={() => onChange(accounts.filter(entry => entry.id !== account.id))}
                        onValidate={() => onValidate(account)}
                    />
                ))
            )}
        </div>
    );
}

export function Accounts({
    config,
    onChange,
    encrypted,
}: {
    config: NitorConfig;
    onChange: (next: NitorConfig) => void;
    encrypted: boolean;
}) {
    const [checks, setChecks] = useState<Record<string, Check>>({});
    const [busy, setBusy] = useState(false);
    const toast = useToast();

    const validate = async (account: AccountConfig) => {
        setChecks(current => ({ ...current, [account.id]: { state: "checking" } }));

        const result = await api.validateToken(account.token, account.proxy);

        setChecks(current => ({
            ...current,
            [account.id]: result.ok
                ? { state: "ok", user: result.user }
                : { state: "bad", error: result.error },
        }));
    };

    const addAccount = (kind: "detectors" | "redeemers") => {
        const list = config[kind];
        const prefix = kind === "detectors" ? "Detector" : "Redeemer";

        onChange({
            ...config,
            [kind]: [...list, { id: newId(), token: "", label: `${prefix}-${list.length + 1}`, proxy: "" }],
        });
    };

    const exportDetectors = async () => {
        if (config.detectors.length === 0) {
            toast("info", "Nothing to export", "Add a detector first.");
            return;
        }

        setBusy(true);
        const result = await api.exportDetectors(config.detectors);
        setBusy(false);

        if (result.canceled) return;
        if (!result.ok) {
            toast("error", "Export failed", result.error);
            return;
        }

        toast("success", `Exported ${result.count} detector${result.count === 1 ? "" : "s"}`);
    };

    // A detector is invalid when it has no token, or its last check failed.
    // Any detector that still needs checking is validated first so a single
    // click covers "unchecked" too.
    const removeInvalidDetectors = async () => {
        if (config.detectors.length === 0) return;

        setBusy(true);
        const toCheck = config.detectors.filter(
            detector => detector.token && checks[detector.id]?.state !== "ok",
        );

        setChecks(current => {
            const next = { ...current };
            for (const detector of toCheck) next[detector.id] = { state: "checking" };
            return next;
        });

        const resolved = await Promise.all(toCheck.map(async detector => ({
            id: detector.id,
            result: await api.validateToken(detector.token, detector.proxy),
        })));

        const fresh: Record<string, Check> = { ...checks };
        for (const { id, result } of resolved) {
            fresh[id] = result.ok
                ? { state: "ok", user: result.user }
                : { state: "bad", error: result.error };
        }

        const bad = new Set<string>();
        for (const detector of config.detectors) {
            if (!detector.token) bad.add(detector.id);
            else if (fresh[detector.id]?.state === "bad") bad.add(detector.id);
        }

        setChecks(fresh);
        setBusy(false);

        if (bad.size === 0) {
            toast("info", "All detectors valid");
            return;
        }

        onChange({
            ...config,
            detectors: config.detectors.filter(detector => !bad.has(detector.id)),
        });
        toast("success", `Removed ${bad.size} invalid detector${bad.size === 1 ? "" : "s"}`);
    };

    return (
        <div className="view">
            <Banner tone={encrypted ? "info" : "warn"}>
                {encrypted
                    ? "Tokens are encrypted on disk with your Windows account key. Copying the config file to another machine will not carry them over."
                    : "Your OS keyring is unavailable, so tokens are stored in plain text. Keep the config file private."}
            </Banner>

            <Section
                title="Detectors — accounts that watch for gift links"
                action={
                    <div style={{ display: "flex", gap: 6 }}>
                        <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            disabled={busy || config.detectors.length === 0}
                            title="Validate every detector and drop the ones that fail"
                            onClick={() => void removeInvalidDetectors()}
                        >
                            <IconTrash size={13} />
                            Remove invalid
                        </button>
                        <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            disabled={busy || config.detectors.length === 0}
                            onClick={() => void exportDetectors()}
                        >
                            <IconDownload size={13} />
                            Export
                        </button>
                        <button type="button" className="btn btn--sm" onClick={() => addAccount("detectors")}>
                            <IconPlus size={13} />
                            Add detector
                        </button>
                    </div>
                }
            >
                <AccountList
                    accounts={config.detectors}
                    checks={checks}
                    emptyIcon={<IconTarget size={18} />}
                    emptyTitle="No detectors"
                    emptyHint="A detector sits in the servers you want watched. It never redeems."
                    onChange={next => onChange({ ...config, detectors: next })}
                    onValidate={validate}
                />
            </Section>

            <Section
                title="Redeemers — accounts that claim the gift"
                action={
                    <button type="button" className="btn btn--sm" onClick={() => addAccount("redeemers")}>
                        <IconPlus size={13} />
                        Add redeemer
                    </button>
                }
            >
                <AccountList
                    accounts={config.redeemers}
                    checks={checks}
                    emptyIcon={<IconUsers size={18} />}
                    emptyTitle="No redeemers"
                    emptyHint="Codes rotate through this list. A rate-limited account falls through to the next."
                    onChange={next => onChange({ ...config, redeemers: next })}
                    onValidate={validate}
                />
            </Section>

            <Section title="Import">
                <div className="card card--pad">
                    <div className="row" style={{ justifyContent: "space-between" }}>
                        <div>
                            <p className="field__label">Bring over a console config.json</p>
                            <p className="field__hint">
                                Reads detectors, redeemers, filters and settings from the standalone CLI config.
                            </p>
                        </div>
                        <button
                            type="button"
                            className="btn"
                            onClick={async () => {
                                const result = await api.importLegacy();
                                if (result.ok && result.config) onChange(result.config);
                            }}
                        >
                            <IconShield size={14} />
                            Import file
                        </button>
                    </div>
                </div>
            </Section>
        </div>
    );
}
