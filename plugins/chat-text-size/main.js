// Headings keep the proportions they have in T3 Code: 20, 18, 16 and 14 px beside 14 px text.
const css = ({ size, lineHeight }) => `
[data-message-role] .chat-markdown { font-size: ${size}px; line-height: ${lineHeight}; }
[data-message-role] .chat-markdown h1 { font-size: 1.43em; }
[data-message-role] .chat-markdown h2 { font-size: 1.29em; }
[data-message-role] .chat-markdown h3 { font-size: 1.14em; }
[data-message-role] .chat-markdown :is(h4, h5, h6) { font-size: 1em; }`;

export function activate(api) {
  let remove = api.addStyle(css(api.settings.all()));
  api.settings.onChange((settings) => {
    remove();
    remove = api.addStyle(css(settings));
  });
}
