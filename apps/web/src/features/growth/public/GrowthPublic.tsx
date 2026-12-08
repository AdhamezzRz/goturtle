import { lazy } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

const Signup = lazy(() => import('./SignupPage'));
const SignupStatus = lazy(() => import('./SignupStatusPage'));
const Pricing = lazy(() => import('./PricingPage'));
const Join = lazy(() => import('./JoinPage'));
const JoinStatus = lazy(() => import('./JoinStatusPage'));

/** Public growth pages, mounted by App.tsx on /signup/*, /join/* and /pricing. */
export default function GrowthPublic() {
  const path = useLocation().pathname.replace(/\/+$/, '') || '/';
  switch (path) {
    case '/signup': return <Signup />;
    case '/signup/status': return <SignupStatus />;
    case '/pricing': return <Pricing />;
    case '/join': return <Join />;
    case '/join/status': return <JoinStatus />;
    default: return <Navigate to={path.startsWith('/join') ? '/join' : '/signup'} replace />;
  }
}
