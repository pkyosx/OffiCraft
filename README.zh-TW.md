<!-- translated from README.md e80d6b611c45938534ae1663922301d91a432a5f -->
<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-officraft-dark.svg">
    <img src="docs/brand/logo-officraft.svg" alt="OffiCraft" height="64">
  </picture>
</h1>

[English](README.md) | **繁體中文**

**打造你自己的 AI 辦公室。** 你來帶領，AI 團隊完成其他的事，並學會你怎麼做決定。

可搭配 **Claude Code** 和 **Codex**，支援 **macOS**、**Windows** 和 **Linux**。它跑在你自己的電腦上，我們不會收集你的使用資料。

[![在 YouTube 觀看 OffiCraft 介紹影片](docs/brand/intro-video.jpg)](https://www.youtube.com/watch?v=kAwrsC-sk4A&list=PLFWOM66Q2vTM)

## 看看實際怎麼用

- **[設定你的辦公室](https://www.youtube.com/watch?v=IgDIT9xiAzE&list=PLFWOM66Q2vTM)**：安裝 OffiCraft，把其他電腦也加進來一起工作，用手機就能管理全部。
- **[交辦第一個任務](https://www.youtube.com/watch?v=iXZbRWzoujs&list=PLFWOM66Q2vTM)**：不用學指令，像寫訊息給同事一樣寫就好。
- **[建立你的團隊](https://www.youtube.com/watch?v=Mzo4GZsGQQA&list=PLFWOM66Q2vTM)**：同一類工作一再出現時，就交給專屬的 AI 成員負責。
- **[讓團隊學會你的做事方式](https://www.youtube.com/watch?v=aBG3UIMglW4&list=PLFWOM66Q2vTM)**：成員邊做邊學，把學到的寫下來，下次就用得上。
- **[一起檢查成果](https://www.youtube.com/watch?v=n7OWSv6FIfc&list=PLFWOM66Q2vTM)**：看改了哪裡、留言，再請成員修改。
- **[保護你的辦公室](https://www.youtube.com/watch?v=Y_kSieAHeIY&list=PLFWOM66Q2vTM)**：決定誰可以進來，不讓密鑰出現在對話裡。
- **[換成你喜歡的樣子](https://www.youtube.com/watch?v=grv6UvP7HNo&list=PLFWOM66Q2vTM)**：查看團隊的用量，也可以請 Mira 設計你專屬的外觀。
- **[用語音和團隊對話](https://www.youtube.com/watch?v=e4si40RUKXU&list=PLFWOM66Q2vTM)**：連接任何支援 MCP 和 OAuth 登入的 AI 工具（影片示範的是 Claude），動口就能交辦工作、回覆請示卡。

## 安裝前請先了解

- **AI 成員工作時不會每一步都請你確認。** 需要你決定時，會在 OffiCraft 裡問你，不會在終端機問。
- **成員用的是你自己的 Claude 或 ChatGPT 帳號。** 你不在的時候，他們也可能繼續工作，所有用量都算在你的帳號上。
- **遵守 AI 服務商的條款是你的責任。** 請閱讀 [Anthropic](https://code.claude.com/docs/en/legal-and-compliance) 和 [OpenAI](https://openai.com/policies/) 的條款。
- **OffiCraft 是獨立專案。** 不是由 Anthropic 或 OpenAI 製作，也沒有獲得它們的背書，與它們沒有從屬關係。

## 安裝

請先看 **[設定你的辦公室](https://www.youtube.com/watch?v=IgDIT9xiAzE&list=PLFWOM66Q2vTM)**，影片會帶你一步一步安裝和設定 OffiCraft。

### macOS 和 Linux

安裝 [Claude Code](https://code.claude.com/docs/en/setup) 或 [Codex](https://developers.openai.com/codex/cli) 並登入，然後執行：

```bash
curl -fsSL https://github.com/pkyosx/OffiCraft/releases/latest/download/install.sh | bash
```

### Windows 10 和 11

用系統管理員身分開啟 PowerShell，執行這個指令，然後重新啟動電腦：

```powershell
wsl --install -d Ubuntu
```

從「開始」功能表開啟 **Ubuntu**。在 Ubuntu 視窗裡安裝 [Claude Code](https://code.claude.com/docs/en/setup) 或 [Codex](https://developers.openai.com/codex/cli) 並登入，然後執行：

```bash
curl -fsSL https://github.com/pkyosx/OffiCraft/releases/latest/download/install.sh | bash
```

## 這是你自己的辦公室

OffiCraft 跑在你自己的電腦上。我們不會收集你的使用資料，所以不知道誰裝了 OffiCraft，也不知道你怎麼用。

如果你喜歡 OffiCraft，歡迎[在 GitHub 給我們一顆星](https://github.com/pkyosx/OffiCraft)，或[訂閱我們的 YouTube 頻道](https://www.youtube.com/@pkyosx?sub_confirmation=1)。
