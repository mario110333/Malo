import { useEffect, useEffectEvent, useState } from 'react';
import { AI_SERVICE_CHANGED, getAiServiceStatus } from '@/lib/ai-service';

/** Read only local settings. Each reconfiguration invalidates the previous review. */
export function useSpaceService(onChange: () => void) {
  const [service, setService] = useState('');
  const reset = useEffectEvent(onChange);
  useEffect(() => {
    let pending: AbortController | undefined;
    const check = () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void getAiServiceStatus(controller.signal)
        .then(({ configured, config }) => {
          if (!controller.signal.aborted)
            setService(
              configured && config
                ? config.endpoint + ' · ' + config.model
                : '',
            );
        })
        .catch(() => {});
    };
    const changed = () => {
      reset();
      setService('');
      check();
    };
    check();
    window.addEventListener(AI_SERVICE_CHANGED, changed);
    return () => {
      pending?.abort();
      window.removeEventListener(AI_SERVICE_CHANGED, changed);
    };
  }, []);
  return service;
}
