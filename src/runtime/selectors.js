// Names for parts of T3 Code's page. Plugins say "composer", not how to find it, so a new
// T3 Code version is dealt with here instead of in every plugin.
//
// `sidegraft doctor` cannot see the page. It searches T3 Code's scripts for the PROBES below
// and names the missing ones. Last compared with T3 Code 0.1.18.
export const SELECTORS = Object.freeze({
  /** Around every page except the ones for pairing and signing in. */
  app: '[data-slot="sidebar-wrapper"]',
  sidebar: '[data-slot="sidebar-inner"]',
  sidebarContent: '[data-slot="sidebar-content"]',
  sidebarFooter: '[data-slot="sidebar-footer"]',
  threadRow: "[data-thread-item]",
  header: "[data-chat-header]",
  conversation: '[data-workspace-area="conversation"]',
  timeline: ".messages-timeline-scroll",
  timelineRow: "[data-timeline-row-kind]",
  toolCall: "[data-work-entry-id]",
  message: "[data-message-id][data-message-role]",
  userMessage: '[data-message-role="user"]',
  assistantMessage: '[data-message-role="assistant"]',
  markdown: ".chat-markdown",
  codeBlock: ".chat-markdown-codeblock",
  composer: "[data-chat-composer-form]",
  composerCard: '[data-slot="composer-host"]',
  composerFooter: "[data-chat-composer-footer]",
  composerEditor: '[data-testid="composer-editor"]',
  threadDetails: "[data-thread-details-card]",
  /** A side chat or subagent in the right panel. The value is its thread id. */
  sidePane: "[data-side-chat-pane]",
  settingsPage: "[data-settings-page-scroll]",
  settingsLink: "[data-settings-section]",
});

/** Text T3 Code's scripts contain while the selectors above, and the bundled plugins, still match something. */
export const PROBES = Object.freeze([
  "sidebar-wrapper",
  "sidebar-inner",
  "sidebar-menu-button",
  "sidebar-content",
  "sidebar-footer",
  "data-thread-item",
  "data-chat-header",
  "data-workspace-area",
  "messages-timeline-scroll",
  "data-timeline-row-kind",
  "turn-fold",
  "work-toggle",
  "work-live",
  "data-timeline-row-id",
  "data-work-entry-id",
  "data-v2-item-type",
  "data-message-id",
  "data-message-role",
  "chat-markdown",
  "chat-markdown-codeblock",
  "data-chat-composer-form",
  "data-chat-composer-footer",
  "data-chat-composer-actions",
  "data-side-chat-pane",
  "composer-host",
  "composer-editor",
  "data-thread-details-card",
  "data-settings-page-scroll",
  "data-settings-section",
  "square-pen",
  // What cache.js and live.js read.
  "t3code:connection-runtime",
  "server-config",
  "run.updated",
  "run-attempt.updated",
  "provider-thread.updated",
  "provider-turn.updated",
]);
