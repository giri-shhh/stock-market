import * as SliderPrimitive from '@radix-ui/react-slider';
import type { ComponentProps } from 'react';

// Controlled multi-thumb Slider using the shadcn/ui composition and Radix keyboard behavior.
export function Slider({ labels, ...props }: ComponentProps<typeof SliderPrimitive.Root> & { labels: string[] }) {
  return <SliderPrimitive.Root data-slot="slider" {...props}>
    <SliderPrimitive.Track data-slot="slider-track">
      <SliderPrimitive.Range data-slot="slider-range" />
    </SliderPrimitive.Track>
    {labels.map(label => <SliderPrimitive.Thumb key={label} aria-label={label} data-slot="slider-thumb" />)}
  </SliderPrimitive.Root>;
}
