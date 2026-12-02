'use client';

import React from 'react';
import { VALTERRA_SHELL_HTML } from '../lib/valterra-shell.js';
import ValterraBootstrap from './ValterraBootstrap.jsx';

const ValterraStaticMarkup = React.memo(
  function ValterraStaticMarkup() {
    return (
      <div
        id="valterra-root"
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: VALTERRA_SHELL_HTML }}
      />
    );
  },
  () => true
);

export default function ValterraPlatform() {
  return (
    <>
      <ValterraStaticMarkup />
      <ValterraBootstrap />
    </>
  );
}
