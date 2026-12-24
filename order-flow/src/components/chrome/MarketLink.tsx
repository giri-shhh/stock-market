import type { ComponentProps } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';

export function MarketLink({ href, ...props }: ComponentProps<'a'> & { href: string }) {
  const routed = useInRouterContext();
  return routed && href.startsWith('/') && href !== '/order-flow.html'
    ? <Link to={href} {...props} />
    : <a href={href} {...props} />;
}
