import { fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { NiftyAnalysis } from './NiftyAnalysis';

afterEach(() => vi.restoreAllMocks());

it('adjusts the chart and options width independently of the height', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);

  function Analysis() {
    const overview = useRef<HTMLDivElement>(null);
    return <>
      <div ref={overview} />
      <NiftyAnalysis overview={overview} options={() => <section>Options chain</section>}>
        <section>Intraday chart</section>
      </NiftyAnalysis>
    </>;
  }

  render(<Analysis />);
  const width = screen.getByRole('separator', { name: 'Resize chart and options widths' });
  const height = screen.getByRole('separator', { name: 'Resize chart and options cards' });
  expect(width).toHaveAttribute('aria-orientation', 'vertical');

  const pointer = { pointerId: 1, button: 0 };
  fireEvent.pointerDown(width, { ...pointer, clientX: 500 });
  fireEvent.pointerMove(width, { ...pointer, clientX: 580 });
  fireEvent.pointerUp(width, pointer);
  expect(width).toHaveAttribute('aria-valuenow', '8');
  expect(width.parentElement?.style.getPropertyValue('--mp-nifty-width-adjustment')).toBe('8%');
  expect(height).toHaveAttribute('aria-valuenow', '0');

  fireEvent.keyDown(width, { key: 'ArrowLeft' });
  expect(width).toHaveAttribute('aria-valuenow', '6');
  fireEvent.keyDown(width, { key: 'End' });
  fireEvent.keyDown(width, { key: 'ArrowRight' });
  expect(width).toHaveAttribute('aria-valuenow', '15');
  fireEvent.keyDown(width, { key: 'Home' });
  expect(width).toHaveAttribute('aria-valuenow', '-15');
});

it('fits both cards and their resize handle to the available height until manually resized', () => {
  const viewportHeight = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
  let compactHandleTop = 637;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('mp-height-handle')) {
      const extra = parseFloat(this.parentElement?.style.getPropertyValue('--mp-nifty-extra-height') || '0');
      return new DOMRect(0, compactHandleTop + extra, 1200, 24);
    }
    return new DOMRect(0, 300, 1200, 331);
  });

  function Overview() {
    const overview = useRef<HTMLDivElement>(null);
    return <>
      <div ref={overview}>Market quotes</div>
      <NiftyAnalysis overview={overview} options={() => <section>Options chain</section>}>
        <section style={{ minBlockSize: 331 }}>Intraday chart</section>
      </NiftyAnalysis>
    </>;
  }

  render(<Overview />);
  const handle = screen.getByRole('separator', { name: 'Resize chart and options cards' });
  expect(handle).toHaveAttribute('aria-valuenow', '239');

  compactHandleTop += 300;
  fireEvent.resize(window);
  expect(handle).toHaveAttribute('aria-valuenow', '0');

  viewportHeight.mockReturnValue(1000);
  fireEvent.resize(window);
  expect(handle).toHaveAttribute('aria-valuenow', '39');

  compactHandleTop -= 300;
  fireEvent.resize(window);
  expect(handle).toHaveAttribute('aria-valuenow', '339');

  const pointer = { pointerId: 1, button: 0 };
  fireEvent.pointerDown(handle, { ...pointer, clientY: 988 });
  fireEvent.pointerMove(handle, { ...pointer, clientY: 928 });
  fireEvent.pointerUp(handle, pointer);
  expect(handle).toHaveAttribute('aria-valuenow', '279');

  viewportHeight.mockReturnValue(1100);
  fireEvent.resize(window);
  expect(handle).toHaveAttribute('aria-valuenow', '279');
});
