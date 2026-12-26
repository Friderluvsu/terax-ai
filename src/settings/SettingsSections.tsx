import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SettingsTab } from "@/modules/settings/openSettingsWindow";
import {
  AiScanIcon,
  GitBranchIcon,
  InformationCircleIcon,
  KeyboardIcon,
  PaintBoardIcon,
  Settings01Icon,
  SourceCodeIcon,
  UserMultiple02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { JSX } from "react";
import { AboutSection } from "./sections/AboutSection";
import { AgentsSection } from "./sections/AgentsSection";
import { EditorSection } from "./sections/EditorSection";
import { ForkSection } from "./sections/ForkSection";
import { GeneralSection } from "./sections/GeneralSection";
import { ModelsSection } from "./sections/ModelsSection";
import { ShortcutsSection } from "./sections/ShortcutsSection";
import { ThemesSection } from "./sections/ThemesSection";

const SECTIONS: {
  id: SettingsTab;
  label: string;
  icon: typeof Settings01Icon;
  component: () => JSX.Element;
}[] = [
  {
    id: "general",
    label: "General",
    icon: Settings01Icon,
    component: GeneralSection,
  },
  {
    id: "editor",
    label: "Editor",
    icon: SourceCodeIcon,
    component: EditorSection,
  },
  {
    id: "themes",
    label: "Themes",
    icon: PaintBoardIcon,
    component: ThemesSection,
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    icon: KeyboardIcon,
    component: ShortcutsSection,
  },
  { id: "models", label: "Models", icon: AiScanIcon, component: ModelsSection },
  {
    id: "agents",
    label: "Agents",
    icon: UserMultiple02Icon,
    component: AgentsSection,
  },
  {
    id: "fork",
    label: "Fork",
    icon: GitBranchIcon,
    component: ForkSection,
  },
  {
    id: "about",
    label: "About",
    icon: InformationCircleIcon,
    component: AboutSection,
  },
];

export function SettingsNav({
  active,
  onChange,
  dragRegion = false,
}: {
  active: SettingsTab;
  onChange: (section: SettingsTab) => void;
  dragRegion?: boolean;
}) {
  return (
    <Tabs
      value={active}
      onValueChange={(v) => onChange(v as SettingsTab)}
      orientation="horizontal"
      className="min-w-0 flex-1 items-center overflow-x-auto"
      data-tauri-drag-region={dragRegion || undefined}
    >
      <TabsList className="mx-auto h-8 shrink-0 bg-muted/40 px-1">
        {SECTIONS.map((t) => (
          <TabsTrigger
            key={t.id}
            value={t.id}
            className="h-6 gap-1.5 px-2.5 text-[12px]"
          >
            <HugeiconsIcon icon={t.icon} size={13} strokeWidth={1.75} />
            <span>{t.label}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export function SettingsContent({ active }: { active: SettingsTab }) {
  const ActiveSection = SECTIONS.find((t) => t.id === active)?.component;
  return (
    <main
      // Remounted per section: it starts at the top and fades in.
      key={active}
      className="terax-view-in min-h-0 flex-1 overflow-y-auto px-8 pt-6 pb-7 "
    >
      <div className="mx-auto w-full max-w-160">
        {ActiveSection && <ActiveSection />}
      </div>
    </main>
  );
}
