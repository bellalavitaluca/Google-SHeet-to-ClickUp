import type { Card } from './ui.js';

/**
 * The response envelopes Google expects from an HTTP add-on endpoint.
 *
 * These wrappers are deliberately the only place the envelope shape appears.
 * The Card payloads themselves are stable, but the surrounding `renderActions`
 * structure is the part most likely to need a tweak against the current
 * Workspace Add-ons docs on first deploy — change it here and every response
 * follows.
 */

export function renderCard(card: Card): unknown {
  return { renderActions: { action: { navigations: [{ pushCard: card }] } } };
}

export function replaceCard(card: Card): unknown {
  return { renderActions: { action: { navigations: [{ updateCard: card }] } } };
}

export function popToRootAndRender(card: Card): unknown {
  return {
    renderActions: { action: { navigations: [{ popToRoot: true }, { updateCard: card }] } },
  };
}

export function notify(message: string): unknown {
  return { renderActions: { action: { notification: { text: message } } } };
}

export function notifyAndReplace(message: string, card: Card): unknown {
  return {
    renderActions: {
      action: {
        notification: { text: message },
        navigations: [{ updateCard: card }],
      },
    },
  };
}

export function openUrl(url: string): unknown {
  return { renderActions: { action: { link: { url, openAs: 'FULL_SIZE', onClose: 'RELOAD' } } } };
}
