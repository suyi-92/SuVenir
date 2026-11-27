import React from 'react';
import { ThemeProvider as BaseThemeProvider, type ThemeProviderProps } from '@sukit/tokens';
import { retainInputModality } from './internal/input-modality.ts';
import { retainScrollAreas } from './internal/scroll-area.ts';

export {
  THEME_PRESETS,
  useTheme,
  type ResolvedThemeMode,
  type ThemeContextValue,
  type ThemeMode,
  type ThemePreset,
  type ThemePresetMeta,
  type ThemeProviderProps,
} from '@sukit/tokens';

/** ThemeProvider enriched with desktop pointer/keyboard modality and custom scroll-area tracking. */
export function ThemeProvider(props: ThemeProviderProps) {
  React.useLayoutEffect(() => (typeof document !== 'undefined' ? retainInputModality(document) : undefined), []);
  React.useLayoutEffect(() => (typeof document !== 'undefined' ? retainScrollAreas(document) : undefined), []);
  return React.createElement(BaseThemeProvider, props);
}

export { Icon, renderIcon, type IconInput, type IconName } from './internal/icons.tsx';
export {
  ActionButton,
  Button,
  IconButton,
  type ActionButtonProps,
  type ActionKind,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
  type IconButtonProps,
} from './components/Button.tsx';
export {
  Divider,
  Inline,
  ScrollArea,
  SettingRow,
  Stack,
  Text,
  type DividerProps,
  type InlineProps,
  type ScrollAreaProps,
  type SettingRowProps,
  type StackProps,
  type TextProps,
} from './components/Layout.tsx';
export {
  NavItem,
  SegmentedControl,
  Tabs,
  type NavItemProps,
  type SegmentedControlProps,
  type SegmentedOption,
  type TabItem,
  type TabsProps,
} from './components/Navigation.tsx';
export {
  Combobox,
  Field,
  SearchField,
  Select,
  SelectField,
  TextArea,
  TextField,
  type ComboboxOption,
  type ComboboxProps,
  type FieldProps,
  type SearchFieldProps,
  type SelectFieldProps,
  type SelectOption,
  type SelectProps,
  type TextAreaProps,
  type TextFieldProps,
} from './components/Inputs.tsx';
export {
  Checkbox,
  RadioGroup,
  Toggle,
  type CheckboxProps,
  type RadioGroupProps,
  type RadioOption,
  type ToggleProps,
} from './components/Selection.tsx';
export {
  Badge,
  Collapsible,
  EmptyState,
  Kbd,
  Notice,
  Progress,
  Spinner,
  type BadgeProps,
  type CollapsibleProps,
  type EmptyStateProps,
  type NoticeProps,
  type ProgressProps,
  type SpinnerProps,
  type Tone,
} from './components/Feedback.tsx';
export {
  ConfirmDialog,
  Dialog,
  Popover,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  useToast,
  type ConfirmDialogProps,
  type DialogActivationOptions,
  type DialogHandle,
  type DialogProps,
  type PopoverProps,
  type ToastProviderProps,
  type TooltipProps,
} from './components/Overlay.tsx';
export {
  ContextMenu,
  DropdownMenu,
  type ContextMenuItem,
  type ContextMenuProps,
  type DropdownMenuItem,
  type DropdownMenuProps,
  type MenuItem,
  type MenuItemEntry,
} from './components/Menus.tsx';
export {
  ThemeModeToggle,
  ThemePicker,
  type ThemeModeToggleProps,
  type ThemePickerProps,
} from './components/ThemeControls.tsx';

// Internal helpers intentionally exported for advanced workbench composition
export { cx, isImeComposingEvent, mergeRefs, Slot } from './internal/utils.ts';
export { retainInputModality, usePointerFocus } from './internal/input-modality.ts';
export { useEscapeCancellation } from './internal/escape-cancellation.ts';
export { bindScrollArea, retainScrollAreas, useScrollArea } from './internal/scroll-area.ts';
