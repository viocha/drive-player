import type { ComponentProps } from 'react';
import { AirPlayButton, CastButton, PiPButton, Text } from '@videojs/react';
import { startText as castStart, stopText as castStop, connectingText as castConnecting } from '@videojs/core/i18n/text/cast';
import { startText as airPlayStart, stopText as airPlayStop } from '@videojs/core/i18n/text/airplay';
import { enterText as pipEnter, exitText as pipExit } from '@videojs/core/i18n/text/pip';
import { AirPlayEnterIcon, AirPlayExitIcon, CastEnterIcon, CastExitIcon, PipEnterIcon, PipExitIcon } from '@videojs/react/icons';

import { AudioTrackMenu } from '@/components/videojs/ui/audio-track-menu';
import { CaptionsSubmenu } from '@/components/videojs/ui/captions-submenu';
import { PlaybackRateSubmenu } from '@/components/videojs/ui/playback-rate-submenu';
import { QualityMenu } from '@/components/videojs/ui/quality-menu';
import { SettingsMenu } from '@/components/videojs/ui/settings-menu';

export type VideoSettingsMenuProps = Omit<NonNullable<ComponentProps<typeof SettingsMenu>>, 'children'>;

function OutputLabel({ text }: { text: { key: string; text: string } }) {
  return <Text token={text.key}>{text.text}</Text>;
}

export function VideoSettingsMenu(props: VideoSettingsMenuProps = {}) {
  return (
    <SettingsMenu {...props}>
      <QualityMenu />
      <AudioTrackMenu />
      <PlaybackRateSubmenu />
      <CaptionsSubmenu />
      <CastButton role="menuitem" className="media-menu-trigger-item media-output-menu-item"
        render={(props, state) => <button {...props}>
          {state.connection === "connected" ? <CastExitIcon className="media-menu-trigger-item-icon" /> : <CastEnterIcon className="media-menu-trigger-item-icon" />}
          <OutputLabel text={state.connection === "connected" ? castStop : state.connection === "connecting" ? castConnecting : castStart} />
        </button>}
      />
      <AirPlayButton role="menuitem" className="media-menu-trigger-item media-output-menu-item"
        render={(props, state) => <button {...props}>
          {state.state === "connected" ? <AirPlayExitIcon className="media-menu-trigger-item-icon" /> : <AirPlayEnterIcon className="media-menu-trigger-item-icon" />}
          <OutputLabel text={state.state === "connected" ? airPlayStop : airPlayStart} />
        </button>}
      />
      <PiPButton role="menuitem" className="media-menu-trigger-item media-output-menu-item"
        render={(props, state) => <button {...props}>
          {state.pip ? <PipExitIcon className="media-menu-trigger-item-icon" /> : <PipEnterIcon className="media-menu-trigger-item-icon" />}
          <OutputLabel text={state.pip ? pipExit : pipEnter} />
        </button>}
      />
    </SettingsMenu>
  );
}
