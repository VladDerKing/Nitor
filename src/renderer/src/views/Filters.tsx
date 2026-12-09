import type { FilterConfig, NitorConfig } from "../api";
import { Banner, ChipInput, Field, Section, Toggle } from "../components";

type ListKey = Exclude<keyof FilterConfig, "ignoreDetectorMessages">;

const PAIRS: { scope: string; allow: ListKey; block: ListKey; }[] = [
    { scope: "Servers", allow: "allowedGuildIds", block: "blockedGuildIds" },
    { scope: "Channels", allow: "allowedChannelIds", block: "blockedChannelIds" },
    { scope: "Posters", allow: "allowedUserIds", block: "blockedUserIds" },
];

export function Filters({
    config,
    onChange,
}: {
    config: NitorConfig;
    onChange: (next: NitorConfig) => void;
}) {
    const setList = (key: ListKey, values: string[]) => {
        onChange({ ...config, filters: { ...config.filters, [key]: values } });
    };

    const guildAllowActive = config.filters.allowedGuildIds.length > 0;

    return (
        <div className="view">
            <Banner>
                An empty allow list means everything passes. A block list entry always wins over an
                allow list entry. Paste IDs or type them — Enter commits each one.
            </Banner>

            {guildAllowActive && (
                <Banner tone="warn">
                    A server allow list is active, so gift codes sent in DMs are skipped. A DM carries no
                    server ID and cannot match the list.
                </Banner>
            )}

            {PAIRS.map(pair => (
                <Section key={pair.scope} title={pair.scope}>
                    <div className="form-grid">
                        <Field
                            label="Only these"
                            hint={config.filters[pair.allow].length === 0
                                ? "Empty — all allowed"
                                : `${config.filters[pair.allow].length} allowed`}
                        >
                            <ChipInput
                                values={config.filters[pair.allow]}
                                placeholder="Paste IDs to restrict"
                                onChange={values => setList(pair.allow, values)}
                            />
                        </Field>

                        <Field
                            label="Never these"
                            hint={config.filters[pair.block].length === 0
                                ? "Empty — none blocked"
                                : `${config.filters[pair.block].length} blocked`}
                        >
                            <ChipInput
                                tone="block"
                                values={config.filters[pair.block]}
                                placeholder="Paste IDs to block"
                                onChange={values => setList(pair.block, values)}
                            />
                        </Field>
                    </div>
                </Section>
            ))}

            <Section title="Behaviour">
                <Toggle
                    label="Ignore links posted by my own detectors"
                    hint="Stops a detector account from sniping a gift that another one of your accounts posted."
                    checked={config.filters.ignoreDetectorMessages}
                    onChange={next =>
                        onChange({
                            ...config,
                            filters: { ...config.filters, ignoreDetectorMessages: next },
                        })}
                />
            </Section>
        </div>
    );
}
