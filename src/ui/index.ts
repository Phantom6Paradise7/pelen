/**
 * SolidJS UI kit: accessible UI Primitives, the App Shell, Theme Switcher, Icon Catalog, chat, AI Settings, system telemetry, evaluation, data and media components.
 *
 * Components are built on `solid-js` 1.9 and `@kobalte/core`, and style themselves with Tailwind v4 utilities over Semantic Tokens.
 * Install the Optional Peers `solid-js`, `@kobalte/core`, `clsx`, `tailwind-merge` and `class-variance-authority`, then import
 * `@pelen/kit/themes/tailwind.css` followed by `@pelen/kit/ui/tailwind.css` in your Tailwind entry stylesheet.
 *
 * @packageDocumentation
 */

export { cn, type ClassValue } from "./cn.js";
export {
  PelenApiProvider,
  pelenEndpoints,
  usePelenApi,
  type PelenApiContextValue,
  type PelenApiProviderProps,
  type PelenEndpoints,
} from "./api/pelen-api.js";
export * from "./icons.js";
export { createTheme, type ThemeController } from "./theme/create-theme.js";
export {
  ThemeSwitcher,
  type ThemeSwitcherMode,
  type ThemeSwitcherProps,
} from "./theme/theme-switcher.js";
export { Alert, AlertDescription, AlertTitle } from "./primitives/alert.js";
export type { AlertDescriptionProps, AlertProps, AlertTitleProps } from "./primitives/alert.js";
export { Badge, badgeVariants, type BadgeProps } from "./primitives/badge.js";
export { Button, buttonVariants, type ButtonProps } from "./primitives/button.js";
export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./primitives/card.js";
export type {
  CardContentProps,
  CardDescriptionProps,
  CardFooterProps,
  CardHeaderProps,
  CardProps,
  CardTitleProps,
} from "./primitives/card.js";
export { Checkbox, type CheckboxProps } from "./primitives/checkbox.js";
export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./primitives/dialog.js";
export type {
  DialogContentProps,
  DialogDescriptionProps,
  DialogFooterProps,
  DialogHeaderProps,
  DialogProps,
  DialogTitleProps,
  DialogTriggerProps,
} from "./primitives/dialog.js";
export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuGroupLabel,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./primitives/dropdown-menu.js";
export type {
  DropdownMenuCheckboxItemProps,
  DropdownMenuContentProps,
  DropdownMenuGroupLabelProps,
  DropdownMenuGroupProps,
  DropdownMenuItemProps,
  DropdownMenuLabelProps,
  DropdownMenuProps,
  DropdownMenuRadioGroupProps,
  DropdownMenuRadioItemProps,
  DropdownMenuSeparatorProps,
  DropdownMenuTriggerProps,
} from "./primitives/dropdown-menu.js";
export { EmptyState, type EmptyStateProps } from "./primitives/empty-state.js";
export { Field, type FieldProps, type FieldRenderProps } from "./primitives/field.js";
export {
  IconButton,
  type IconButtonProps,
  type IconButtonSize,
} from "./primitives/icon-button.js";
export { Input, type InputProps } from "./primitives/input.js";
export { Kbd, type KbdProps } from "./primitives/kbd.js";
export { Label, type LabelProps } from "./primitives/label.js";
export { Popover, PopoverContent, PopoverTrigger } from "./primitives/popover.js";
export type {
  PopoverContentProps,
  PopoverProps,
  PopoverTriggerProps,
} from "./primitives/popover.js";
export {
  ProgressBar,
  type ProgressBarProps,
  type ProgressSegment,
  type ProgressTone,
} from "./primitives/progress-bar.js";
export { Select, type SelectOption, type SelectProps } from "./primitives/select.js";
export { Separator, type SeparatorProps } from "./primitives/separator.js";
export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "./primitives/sheet.js";
export type {
  SheetCloseProps,
  SheetContentProps,
  SheetProps,
  SheetTitleProps,
  SheetTriggerProps,
} from "./primitives/sheet.js";
export { Skeleton, type SkeletonProps } from "./primitives/skeleton.js";
export { Spinner, type SpinnerProps } from "./primitives/spinner.js";
export { Switch, type SwitchProps } from "./primitives/switch.js";
export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./primitives/table.js";
export type {
  TableBodyProps,
  TableCaptionProps,
  TableCellProps,
  TableHeadProps,
  TableHeaderProps,
  TableProps,
  TableRowProps,
} from "./primitives/table.js";
export { Tabs, TabsContent, TabsList, TabsTrigger } from "./primitives/tabs.js";
export type {
  TabsContentProps,
  TabsListProps,
  TabsProps,
  TabsTriggerProps,
} from "./primitives/tabs.js";
export { Textarea, type TextareaProps } from "./primitives/textarea.js";
export {
  toast,
  Toaster,
  type ToasterPlacement,
  type ToasterProps,
  type ToastFn,
  type ToastOptions,
  type ToastVariant,
} from "./primitives/toast.js";
export { Tooltip, TooltipContent, TooltipTrigger } from "./primitives/tooltip.js";
export type {
  TooltipContentProps,
  TooltipProps,
  TooltipTriggerProps,
} from "./primitives/tooltip.js";
export { AppShell, type AppShellProps } from "./shell/app-shell.js";
export { MobileTopbar, type MobileTopbarProps } from "./shell/mobile-topbar.js";
export { PageHeader, type PageHeaderProps } from "./shell/page-header.js";
export {
  isNavItemActive,
  SidebarNav,
  type NavItem,
  type NavSection,
  type ShellLink,
  type ShellLinkProps,
  type SidebarNavProps,
} from "./shell/sidebar-nav.js";
export {
  createPelenChat,
  type CreatePelenChatOptions,
  type PelenChat,
} from "./chat/create-pelen-chat.js";
export { Markdown, safeHref, type MarkdownProps } from "./chat/markdown.js";
export { ToolCallPill, type ToolCallPillProps } from "./chat/tool-call-pill.js";
export {
  ChatActivityIndicator,
  type ChatActivityIndicatorProps,
} from "./chat/chat-activity-indicator.js";
export {
  AttachmentStrip,
  formatBytes,
  type AttachmentStripProps,
  type ComposerAttachment,
} from "./chat/attachment-strip.js";
export {
  ChatComposer,
  formatElapsed,
  type ChatComposerProps,
  type ComposerVoice,
} from "./chat/chat-composer.js";
export {
  createVoiceRecorder,
  type VoiceRecorder,
  type VoiceRecorderOptions,
  type VoiceRecorderState,
} from "./chat/create-voice-recorder.js";
export { ChatMessage, type ChatMessageProps } from "./chat/chat-message.js";
export type {
  ChatRenderIds,
  ChatRenderAction,
  ChatRenderContext,
  ChatPartRenderer,
  ChatRendererMap,
  ChatMediaSegment,
  ChatRendererProps,
} from "./chat/chat-renderers.js";
export { ChatThread, type ChatThreadProps } from "./chat/chat-thread.js";
export { ChatSessionList, type ChatSessionListProps } from "./chat/chat-session-list.js";
export { ChatPanel, type ChatPanelProps } from "./chat/chat-panel.js";
export { ChatLauncher, type ChatLauncherProps } from "./chat/chat-launcher.js";
export { ChatSidebar, clampChatWidth, type ChatSidebarProps } from "./chat/chat-sidebar.js";
export {
  createAiSettings,
  type AiSettingsController,
  type CreateAiSettingsOptions,
} from "./ai/create-ai-settings.js";
export { ModelPicker, type ModelPickerProps } from "./ai/model-picker.js";
export {
  FallbackLadderEditor,
  type FallbackLadderEditorProps,
} from "./ai/fallback-ladder-editor.js";
export {
  ProviderStatusList,
  formatCooldownTime,
  type ProviderStatusListProps,
} from "./ai/provider-status-list.js";
export { AiSettingsPanel, type AiSettingsPanelProps } from "./ai/ai-settings-panel.js";
export { formatCostUsd, formatTokenCount } from "./ai/format-usage.js";
export { CostBadge, type CostBadgeProps } from "./ai/cost-badge.js";
export {
  createUsageCost,
  type CreateUsageCostOptions,
  type UsageCostController,
  type UsageCostRange,
} from "./ai/create-usage-cost.js";
export { UsageCostPanel, type UsageCostPanelProps } from "./ai/usage-cost-panel.js";
export { CodeBlock, type CodeBlockProps } from "./code/code-block.js";
export { AudioPlayer, type AudioPlayerProps } from "./media/audio-player.js";
export { VideoPlayer, type VideoPlayerProps } from "./media/video-player.js";
export {
  ImageViewer,
  type ImageViewerItem,
  type ImageViewerProps,
} from "./media/image-viewer.js";
export { MediaCard, type MediaCardItem, type MediaCardProps } from "./media/media-card.js";
export { AssetGrid, type AssetGridProps } from "./media/asset-grid.js";
export {
  BarChart,
  type BarChartItem,
  type BarChartOrientation,
  type BarChartProps,
  type BarChartSeries,
  type BarChartThreshold,
} from "./data/bar-chart.js";
export {
  CompareBar,
  computeLineDiff,
  DiffView,
  type CompareBarProps,
  type DiffLine,
  type DiffLineKind,
  type DiffViewFormat,
  type DiffViewMode,
  type DiffViewProps,
} from "./data/diff-view.js";
export {
  MetricCard,
  type MetricCardDeltaTone,
  type MetricCardProps,
} from "./data/metric-card.js";
export {
  DataTable,
  type DataTableColumn,
  type DataTableDensity,
  type DataTableProps,
  type DataTableResponsiveMode,
  type DataTableSort,
  type DataTableSortDirection,
} from "./data/data-table.js";
export {
  SequenceCard,
  type SequenceCardProps,
} from "./sequence/sequence-card.js";
export type {
  SequenceGroup,
  SequenceMetricChip,
  SequenceOrientation,
  SequenceSnapshot,
  SequenceStep,
  SequenceTone,
} from "./sequence/types.js";
export {
  createSystemTelemetry,
  type CreateSystemTelemetryOptions,
  type SystemTelemetryController,
} from "./system/create-system-telemetry.js";
export {
  SystemStatusStrip,
  type SystemStatusStripProps,
  type SystemStatusStripVariant,
} from "./system/system-status-strip.js";
export {
  HardwareCard,
  Sparkline,
  type HardwareCardProps,
  type HardwareTone,
  type SparklineProps,
} from "./system/hardware-card.js";
export { CpuCard, type CpuCardProps } from "./system/cpu-card.js";
export { GpuCard, type GpuCardProps } from "./system/gpu-card.js";
export { RamCard, type RamCardProps } from "./system/ram-card.js";
export { DiskCard, type DiskCardProps } from "./system/disk-card.js";
export {
  createEvalLab,
  type CreateEvalLabOptions,
  type EvalLabController,
  type EvalLabTab,
} from "./eval/create-eval-lab.js";
export {
  EvalArtifactPreview,
  type EvalArtifactPreviewProps,
} from "./eval/eval-artifact-preview.js";
export {
  EvalHumanReviewForm,
  type EvalHumanReviewFormProps,
} from "./eval/eval-human-review-form.js";
export { EvalOverview, type EvalOverviewProps } from "./eval/eval-overview.js";
export {
  EvalCaseInspector,
  type EvalCaseInspectorProps,
} from "./eval/eval-case-inspector.js";
export {
  EvalRunLaunchDialog,
  type EvalRunLaunchDialogProps,
} from "./eval/eval-run-launch-dialog.js";
export {
  EvalDatasetWorkspace,
  type EvalDatasetWorkspaceProps,
} from "./eval/eval-dataset-workspace.js";
export {
  EvalScorerStudio,
  type EvalScorerStudioProps,
} from "./eval/eval-scorer-studio.js";
export {
  EvalRunWorkspace,
  type EvalRunWorkspaceProps,
} from "./eval/eval-run-workspace.js";
export {
  EvalCompareView,
  type EvalCompareViewProps,
} from "./eval/eval-compare-view.js";
export { EvalLab, type EvalLabProps } from "./eval/eval-lab.js";
