/**
 * The top of a library section (Videos or Music): its views, where it offers
 * more than one, and the button that adds a folder. A section with no folders
 * asks for one instead. A folder leaves the library from its tile's
 * right-click menu on Home.
 */
import { Film, FolderPlus, Music } from "lucide-react";
import type { Section } from "../../utils/library";
import { libraryText } from "../../utils/libraryText";

export type SectionTab = "folders" | "all" | "songs";

export const SECTION_TABS: Record<Section, readonly SectionTab[]> = {
  videos: ["folders", "all"],
  music: ["songs", "folders"],
};

/** The views a section offers. Videos has both only where the viewer switched them on in Settings. */
export function offeredTabs(section: Section, videoTabs: boolean): readonly SectionTab[] {
  return section === "videos" && !videoTabs ? ["folders"] : SECTION_TABS[section];
}

/** The view on screen: the one picked last, unless the section no longer offers it. */
export function currentTab(offered: readonly SectionTab[], picked: SectionTab): SectionTab {
  return offered.includes(picked) ? picked : offered[0];
}

export function SectionHeader({
  section,
  tabs,
  tab,
  onTab,
  onAdd,
}: {
  section: Section;
  tabs: readonly SectionTab[];
  tab: SectionTab;
  onTab: (tab: SectionTab) => void;
  onAdd: () => void;
}) {
  const t = libraryText();
  return (
    <header className="explorer-head">
      <div className="explorer-head__row">
        <h1 className="explorer-head__title">{t.section[section]}</h1>
        {tabs.length > 1 && (
          <div className="explorer-tabs" role="tablist">
            {tabs.map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                className="explorer-tabs__tab"
                aria-selected={tab === value}
                onClick={() => onTab(value)}
              >
                {t.tabs[value]}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="explorer-head__add" onClick={onAdd}>
          <FolderPlus size={16} />
          <span>{t.addFolder}</span>
        </button>
      </div>
    </header>
  );
}

/** Shown where a section, or the whole library, has no folders yet. */
export function AskForFolder({ sections, onAdd }: { sections: readonly Section[]; onAdd: (section: Section) => void }) {
  const t = libraryText();
  const both = sections.length > 1;
  return (
    <div className="explorer-ask">
      <span className="explorer-ask__icon" aria-hidden="true">
        {sections[0] === "music" ? <Music size={30} strokeWidth={1.5} /> : <Film size={30} strokeWidth={1.5} />}
      </span>
      <strong className="explorer-ask__title">{both ? t.welcomeTitle : t.askTitle[sections[0]]}</strong>
      <span className="explorer-ask__text">{both ? t.welcomeText : t.askText}</span>
      <div className="explorer-ask__actions">
        {sections.map((section, index) => (
          <button key={section} type="button" className="explorer-ask__button" data-primary={index === 0 || undefined} onClick={() => onAdd(section)}>
            <FolderPlus size={16} />
            {t.addFolderTo[section]}
          </button>
        ))}
      </div>
    </div>
  );
}
