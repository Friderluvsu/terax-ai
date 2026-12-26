import { type ComponentProps, lazy, Suspense, useRef } from "react";
import { useTabSwitchMotion } from "./useTabSwitchMotion";
import { cn } from "@/lib/utils";
import { AiDiffStack, EditorStack, GitDiffStack } from "@/modules/editor";
import { GitHistoryStack } from "@/modules/git-history";
import { MarkdownStack } from "@/modules/markdown";
import { PreviewStack } from "@/modules/preview";
import type { SettingsTab as SettingsSection } from "@/modules/settings/openSettingsWindow";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Tab } from "@/modules/tabs";
import { TerminalStack } from "@/modules/terminal";

const EmbeddedSettings = lazy(() => import("@/settings/EmbeddedSettings"));

type TerminalStackProps = ComponentProps<typeof TerminalStack>;
type EditorStackProps = ComponentProps<typeof EditorStack>;
type PreviewStackProps = ComponentProps<typeof PreviewStack>;
type AiDiffStackProps = ComponentProps<typeof AiDiffStack>;
type GitHistoryStackProps = ComponentProps<typeof GitHistoryStack>;

type Props = {
  tabs: Tab[];
  activeId: number;
  activeTab: Tab | undefined;
  registerTerminalHandle: TerminalStackProps["registerHandle"];
  onSearchReady: TerminalStackProps["onSearchReady"];
  onCwd: TerminalStackProps["onCwd"];
  onExit: TerminalStackProps["onExit"];
  onFocusLeaf: TerminalStackProps["onFocusLeaf"];
  paneActions: TerminalStackProps["paneActions"];
  registerEditorHandle: EditorStackProps["registerHandle"];
  onEditorDirtyChange: EditorStackProps["onDirtyChange"];
  onEditorCloseTab: EditorStackProps["onCloseTab"];
  registerPreviewHandle: PreviewStackProps["registerHandle"];
  onPreviewUrlChange: PreviewStackProps["onUrlChange"];
  onAiDiffAccept: AiDiffStackProps["onAccept"];
  onAiDiffReject: AiDiffStackProps["onReject"];
  onOpenCommitFile: GitHistoryStackProps["onOpenCommitFile"];
  onGitHistorySearchHandle: GitHistoryStackProps["onSearchHandle"];
  onSetMarkdownView: EditorStackProps["onSetMarkdownView"];
  onOpenFile: (path: string) => void;
  onRunScript: EditorStackProps["onRunScript"];
  onSetDocView: EditorStackProps["onSetDocView"];
  untitledActions: EditorStackProps["untitledActions"];
  explorerRoot: string | null;
  onSettingsSectionChange: (section: SettingsSection) => void;
};

const LAYER = "absolute inset-0";
const HIDDEN = "invisible pointer-events-none";

/**
 * Stacks every tab-kind surface absolutely on top of each other and toggles
 * visibility off the active tab, so panes keep their mounted state (terminal
 * buffers, editor scroll, ...) when switching tabs.
 *
 * Layers sit flush inside the workspace pane; only the terminal layer is inset,
 * because the terminal draws glyphs right up to its container edge.
 */
export function WorkspaceSurface({
  tabs,
  activeId,
  activeTab,
  registerTerminalHandle,
  onSearchReady,
  onCwd,
  onExit,
  onFocusLeaf,
  paneActions,
  registerEditorHandle,
  onEditorDirtyChange,
  onEditorCloseTab,
  registerPreviewHandle,
  onPreviewUrlChange,
  onAiDiffAccept,
  onAiDiffReject,
  onOpenCommitFile,
  onGitHistorySearchHandle,
  onSetMarkdownView,
  onOpenFile,
  onRunScript,
  onSetDocView,
  untitledActions,
  explorerRoot,
  onSettingsSectionChange,
}: Props) {
  const paneFrames = usePreferencesStore((s) => s.paneFrames);
  const kind = activeTab?.kind;
  const isTerminalTab = kind === "terminal";
  const isEditorTab = kind === "editor";
  const isPreviewTab = kind === "preview";
  const isMarkdownTab = kind === "markdown";
  const isAiDiffTab = kind === "ai-diff";
  const isGitDiffTab = kind === "git-diff" || kind === "git-commit-file";
  const isGitHistoryTab = kind === "git-history";

  const surfaceRef = useRef<HTMLDivElement>(null);
  useTabSwitchMotion(surfaceRef, tabs, activeId);

  return (
    <div ref={surfaceRef} className="relative h-full min-h-0">
      <div
        className={cn(
          LAYER,
          // Framed panes bring their own margin, per tab (TerminalStack).
          !paneFrames && "px-3 pt-2 pb-2",
          !isTerminalTab && "invisible pointer-events-none",
        )}
        aria-hidden={!isTerminalTab}
      >
        <TerminalStack
          tabs={tabs}
          activeId={activeId}
          registerHandle={registerTerminalHandle}
          onSearchReady={onSearchReady}
          onCwd={onCwd}
          onExit={onExit}
          onFocusLeaf={onFocusLeaf}
          paneActions={paneActions}
        />
      </div>
      <div
        className={cn(LAYER, isEditorTab ? undefined : HIDDEN)}
        aria-hidden={!isEditorTab}
      >
        <EditorStack
          tabs={tabs}
          activeId={activeId}
          registerHandle={registerEditorHandle}
          onDirtyChange={onEditorDirtyChange}
          onCloseTab={onEditorCloseTab}
          onSetMarkdownView={onSetMarkdownView}
          onRunScript={onRunScript}
          onSetDocView={onSetDocView}
          untitledActions={untitledActions}
          rootHint={explorerRoot}
        />
      </div>
      <div
        className={cn(LAYER, isPreviewTab ? undefined : HIDDEN)}
        aria-hidden={!isPreviewTab}
      >
        <PreviewStack
          tabs={tabs}
          activeId={activeId}
          registerHandle={registerPreviewHandle}
          onUrlChange={onPreviewUrlChange}
        />
      </div>
      <div
        className={cn(LAYER, isMarkdownTab ? undefined : HIDDEN)}
        aria-hidden={!isMarkdownTab}
      >
        <MarkdownStack
          tabs={tabs}
          activeId={activeId}
          onSetMarkdownView={onSetMarkdownView}
          onOpenFile={onOpenFile}
        />
      </div>
      <div
        className={cn(LAYER, isAiDiffTab ? undefined : HIDDEN)}
        aria-hidden={!isAiDiffTab}
      >
        <AiDiffStack
          tabs={tabs}
          activeId={activeId}
          onAccept={onAiDiffAccept}
          onReject={onAiDiffReject}
        />
      </div>
      <div
        className={cn(LAYER, isGitDiffTab ? undefined : HIDDEN)}
        aria-hidden={!isGitDiffTab}
      >
        <GitDiffStack tabs={tabs} activeId={activeId} />
      </div>
      <div
        className={cn(LAYER, isGitHistoryTab ? undefined : HIDDEN)}
        aria-hidden={!isGitHistoryTab}
      >
        <GitHistoryStack
          tabs={tabs}
          activeId={activeId}
          onOpenCommitFile={onOpenCommitFile}
          onSearchHandle={onGitHistorySearchHandle}
        />
      </div>
      {activeTab?.kind === "settings" && (
        // Opaque while the chunk loads: the hidden terminal's canvas is below.
        <div className={cn(LAYER, "bg-background")}>
          <Suspense fallback={null}>
            <EmbeddedSettings
              section={activeTab.section}
              onSectionChange={onSettingsSectionChange}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
