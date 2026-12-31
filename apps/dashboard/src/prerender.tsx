import { renderToString } from 'react-dom/server';
import { ApiClient } from './api.js';
import { LandingPage } from './LandingPage.js';

export function renderLandingHtml(): string {
  const api = new ApiClient('');
  return renderToString(
    <LandingPage
      api={api}
      onOpenAuth={() => {}}
      onOpenLegal={() => {}}
    />,
  );
}
