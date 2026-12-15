import { StackActions } from '@react-navigation/native';
import { parseDeepLink } from 'Api/linking';
import * as Linking from 'expo-linking';
import { TABS_SCREEN } from 'Navigation/navigationRoutes';
import { useEffect } from 'react';
import { openLinkInBrowser } from 'Util/Link';
import { navigationRef, push } from 'Util/Navigation';

/**
 * Listens for incoming deep links (both cold start and while running) and
 * either navigates to the matching screen or hands the link off to the
 * external browser.
 *
 * Rendered inside the NavigationContainer so navigation is ready. Renders
 * nothing.
 */
export const DeepLinkHandler = () => {
  useEffect(() => {
    const handleUrl = (url: string | null) => {
      if (!url) {
        return;
      }

      const target = parseDeepLink(url);
      if (!target) {
        return;
      }

      if (target.kind === 'browser') {
        openLinkInBrowser(target.url);

        return;
      }

      // Film pages live in the tab stacks, while the player sits above the tabs in the
      // root stack - pushed from there the film lands under the player, which stays on
      // screen. Close whatever covers the tabs first.
      const root = navigationRef.isReady() ? navigationRef.getRootState() : undefined;

      if (root && root.routes[root.index]?.name !== TABS_SCREEN) {
        navigationRef.dispatch({ ...StackActions.popToTop(), target: root.key });
      }

      push(target.screen, target.params);
    };

    // Cold start: the app was opened by a link.
    Linking.getInitialURL().then(handleUrl);

    // Warm: a link arrived while the app is already running.
    const subscription = Linking.addEventListener('url', ({ url }) => handleUrl(url));

    return () => subscription.remove();
  }, []);

  return null;
};

export default DeepLinkHandler;
