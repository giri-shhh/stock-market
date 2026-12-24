import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Dropdown } from './Dropdown';

it('keeps the label, focus ref and controlled value on the same control', () => {
  const ref = createRef<HTMLSelectElement>();
  const change = vi.fn();
  render(<label>Plan
    <Dropdown ref={ref} className="mf-control" value="" onChange={event => change(event.currentTarget.value)}>
      <option value="">All plans</option>
      <option>Direct</option>
    </Dropdown>
  </label>);

  const control = screen.getByRole('combobox', { name: 'Plan' });
  expect(control).toHaveClass('dropdown', 'mf-control');
  ref.current?.focus();
  expect(control).toHaveFocus();
  fireEvent.change(control, { target: { value: 'Direct' } });
  expect(change).toHaveBeenCalledWith('Direct');
  expect(control).toHaveValue('');
});

it('preserves grouped options, disabled choices and form reset', () => {
  render(<form aria-label="Filters">
    <Dropdown name="market" aria-label="Market" defaultValue="us">
      <optgroup label="Markets">
        <option disabled value="">Choose</option>
        <option value="us">United States</option>
        <option value="in">India</option>
      </optgroup>
    </Dropdown>
  </form>);

  const form = screen.getByRole('form') as HTMLFormElement;
  expect(screen.getByRole('option', { name: 'Choose' })).toBeDisabled();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'in' } });
  expect(new FormData(form).get('market')).toBe('in');
  form.reset();
  expect(new FormData(form).get('market')).toBe('us');
});
