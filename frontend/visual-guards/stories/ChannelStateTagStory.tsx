// CT story for the state tag of 通道加密 in the avatar menu. The dropdown is
// mounted inside the production ancestor chain by class (.topbar >
// .topbar__actions > .profile-menu), because it is right-anchored to the pill.
import { useEffect, useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { ProfileDropdown } from "../../src/components/ProfileDropdown";
import { ChannelStatusProvider } from "../../src/hooks/useChannelStatus";
import { __resetMock, mockApi } from "../../src/api/mock";

export function ChannelStateTagStory({ enforce, channelAvailable }: { enforce: boolean; channelAvailable: boolean }) {
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    __resetMock();
    mockApi.getChannelStatus = async () => ({
      enforce,
      channelAvailable,
      migrationComplete: channelAvailable,
      unmigratedMachines: [],
      unmigratedMembers: [],
      machines: {},
      legacyMemberIds: [],
      autoEnforcePending: false,
    });
    setSeeded(true);
  }, [enforce, channelAvailable]);
  if (!seeded) return null;
  return (
    <I18nProvider>
      <ChannelStatusProvider>
        <header className="topbar">
          <div className="topbar__brand">OffiCraft</div>
          <div className="topbar__actions">
            <div className="profile-menu">
              <button className="profile-pill" type="button">
                <span className="profile-pill__name">CEO</span>
              </button>
              <ProfileDropdown
                open
                onClose={() => {}}
                userName="CEO"
                setOwnerName={() => {}}
                ownerAvatarUrl=""
                uploadOwnerAvatar={async () => {}}
                removeOwnerAvatar={async () => {}}
              />
            </div>
          </div>
        </header>
      </ChannelStatusProvider>
    </I18nProvider>
  );
}
