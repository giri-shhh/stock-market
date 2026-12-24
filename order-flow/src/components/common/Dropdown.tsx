import type { ComponentPropsWithRef } from 'react';
import './dropdown.css';

type DropdownProps = Omit<ComponentPropsWithRef<'select'>, 'multiple' | 'size'>;

export function Dropdown({ className, ...props }: DropdownProps) {
  return <select {...props} className={className ? `dropdown ${className}` : 'dropdown'} />;
}
