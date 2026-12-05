/**
 * 第三方署名与许可说明（渲染进程可安全读取的常量，避免运行时文件协议限制）。
 * 与根目录 THIRD_PARTY_NOTICES.txt 内容一致；两者同步修改。
 */

/** 自研代码许可说明。 */
export const MIT_NOTICE = `WorkBuddy Desktop Pet —— 自研代码许可
Copyright (c) 2026 胡航 (Hu Hang) · 本软件由胡航制作

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, subject to the following conditions:
The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.

注意：本 MIT 许可仅覆盖自研代码，不覆盖下方奶蛙素材。`;

/** 奶蛙素材许可说明（PolyForm Noncommercial 1.0.0）。 */
export const NAIWA_NOTICE = `奶蛙形象素材（naiwa-frog）
来源：https://github.com/yugh6/Naiwa （作者 yugh6，抖音：握石竹）
许可：PolyForm Noncommercial License 1.0.0
      https://polyformproject.org/licenses/noncommercial/1.0.0/

- 仅限个人非商业使用；不得用于任何商业目的（付费发行、内购、广告、商业宣传等）。
- 允许修改与衍生；本项目仅做裁帧与 APNG 合成（待机/眨眼/环视/捧腹大笑）。
- 不得冒充原创：再分发须保留本署名与许可说明。
- 详见 renderer/pet/skins/naiwa-frog/NOTICE.md。`;

/** 其他第三方依赖许可摘要。 */
export const DEPENDENCY_NOTICES = `第三方依赖
- Three.js 0.160.1 —— MIT License，Copyright (c) 2010-2024 three.js authors
- Electron 20.16.0 —— MIT License，Copyright (c) 2013-2024 GitHub, Inc.
- axios 1.21.1 —— MIT License，Copyright (c) 2014-present Matt Zabriskie（音源插件运行依赖）
- crypto-js 4.2.0 —— MIT License，Copyright (c) 2009-2013 Jeff Mott（音源插件运行依赖）
- Node.js 内置模块 —— MIT License

音源插件机制说明
- 在线音源来自用户自行安装的插件（兼容 MusicFree 插件协议，参考
  https://github.com/maotoumao/MusicFree ，AGPL-3.0，本项目未复制其代码）；
- 播放器本体零内置第三方音源插件，不预置任何抓取商业曲库的插件；
- 唯一随包内置的是自研默认音源「开放音乐·ccMixter」：音源为 ccMixter
  音乐社区全部以 Creative Commons 许可发布的原创/混音作品，可合法自由聆听；
- 插件由用户显式安装并可随时卸载，插件产生的数据与版权责任由使用者承担，
  请仅在授权范围内使用；安装来源不明的插件存在安全风险，请自行鉴别。`;

/** 星漫剧场参考与致谢。 */
export const DRAMA_NOTICE = `星漫剧场 / ApexDrama 参考与致谢
- 产品形态、页面结构、主题与交互参考 open-apex-drama：
  https://github.com/Sxuan-Coder/open-apex-drama
- 上游采用 GNU AGPL-3.0：https://www.gnu.org/licenses/agpl-3.0.html
- 本工程使用 Electron + HTML/CSS/ESM 实现本地等效体验，未复制 Flutter/Dart 源码。
- 内置剧名与基础字段来自上游 mock 演示数据；分镜画面与台词为本地生成。
- 不内置、不请求、不抓取第三方短剧平台接口或内容；支持用户导入自备本地视频。`;

/** 用户上传内容责任声明。 */
export const USER_CONTENT_NOTICE = `用户上传内容
你上传的图片、主题配置与角色图片仅保存在本机 userData 目录，不联网、不上传。
上传图片的版权与合规性由上传者自行负责；本项目不主张对用户图片拥有任何权利。`;

/** 完整署名文本（供「关于」弹层一次性展示）。 */
export const THIRD_PARTY_NOTICES = [
  'WorkBuddy Desktop Pet —— 关于与第三方署名许可',
  '',
  '制作：胡航（Hu Hang）',
  '',
  '【重要】整体项目因包含奶蛙 NC 素材，仅限个人非商业使用；不得商用、不得冒充原创。',
  '',
  '════ 自研代码（MIT）════',
  MIT_NOTICE,
  '',
  '════ 奶蛙素材（PolyForm Noncommercial 1.0.0）════',
  NAIWA_NOTICE,
  '',
  '════ 第三方依赖 ════',
  DEPENDENCY_NOTICES,
  '',
  '════ 星漫剧场 / ApexDrama（AGPL-3.0）════',
  DRAMA_NOTICE,
  '',
  '════ 用户上传内容 ════',
  USER_CONTENT_NOTICE
].join('\n');

export default THIRD_PARTY_NOTICES;
