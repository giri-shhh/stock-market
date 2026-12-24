import { fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installAutoHideScrollbars } from './scrollbars';

describe('auto-hiding scrollbars', () => {
  let dispose: () => void;
  let panel: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    dispose = installAutoHideScrollbars();
    panel = document.body.appendChild(document.createElement('div'));
  });

  afterEach(() => {
    dispose();
    panel.remove();
    vi.useRealTimers();
  });

  it('ignores automatic positioning, hover and input outside the panel', () => {
    fireEvent.scroll(panel);
    expect(panel).not.toHaveAttribute('data-scrolling');
    fireEvent.mouseOver(panel);
    fireEvent.wheel(document.body);
    fireEvent.scroll(panel);
    expect(panel).not.toHaveAttribute('data-scrolling');
  });

  it('only reveals the scrolling element and waits for the last scroll to hide it', () => {
    const list = panel.appendChild(document.createElement('div'));
    const item = list.appendChild(document.createElement('div'));
    fireEvent.wheel(item);
    expect(list).not.toHaveAttribute('data-scrolling');

    fireEvent.scroll(list);
    expect(list).toHaveAttribute('data-scrolling');
    expect(panel).not.toHaveAttribute('data-scrolling');
    expect(document.documentElement).not.toHaveAttribute('data-scrolling');

    vi.advanceTimersByTime(400);
    fireEvent.scroll(list);
    vi.advanceTimersByTime(400);
    expect(list).toHaveAttribute('data-scrolling');
    vi.advanceTimersByTime(200);
    expect(list).not.toHaveAttribute('data-scrolling');
  });

  it('hides the viewport and panel independently', () => {
    fireEvent.keyDown(document.body, { key: 'PageDown' });
    fireEvent.scroll(document);
    expect(document.documentElement).toHaveAttribute('data-scrolling');
    vi.advanceTimersByTime(300);
    fireEvent.touchMove(panel);
    fireEvent.scroll(panel);
    vi.advanceTimersByTime(300);
    expect(document.documentElement).not.toHaveAttribute('data-scrolling');
    expect(panel).toHaveAttribute('data-scrolling');
    vi.advanceTimersByTime(300);
    expect(panel).not.toHaveAttribute('data-scrolling');
  });
});
