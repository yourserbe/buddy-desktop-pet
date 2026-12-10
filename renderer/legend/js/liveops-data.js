'use strict';

/** 《烬火纪元》月度玩法的原创静态数据；无网络、第三方素材或运行时依赖。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.LG = root.LG || {}; root.LG.LIVE = api; }
}(typeof self !== 'undefined' ? self : this, function () {
  const SAVE_KEY = 'buddy.legend.save.v2';
  const LEGACY_KEY = 'buddy.legend.save.v1';
  const SERVER_NAMES = ['烬火一区', '烬火二区', '烬火三区'];
  const CURRENCIES = Object.freeze([
    { id: 'gold', name: '金币' }, { id: 'gems', name: '元宝' },
    { id: 'diamonds', name: '钻石' }, { id: 'voucherCents', name: '代金券' }
  ]);
  /** 元宝祈愿池：六条途径的静态配置。元宝只能通过玩法获得，不能用钻石直接购买。 */
  const GEMS_SHRINE = Object.freeze({
    freePerDay: 3,
    onlinePerDay: 6,
    exchangePerDay: 10,
    exchangeDiamonds: 100,
    exchangeGems: 200,
    activeSources: Object.freeze({ kill: 1, elite: 2, boss: 5, draw: 3, activity: 2, story: 5, egg: 5 }),
    killDrops: Object.freeze({ normal: 2, elite: 8, boss: 30 }),
    activeTiers: Object.freeze([
      { id: 'a30', points: 30, gems: 50, name: '初识祈愿' },
      { id: 'a60', points: 60, gems: 100, name: '渐入佳境' },
      { id: 'a100', points: 100, gems: 200, name: '勤勉不息' },
      { id: 'a150', points: 150, gems: 400, name: '巡界不倦' },
      { id: 'a240', points: 240, gems: 800, name: '天穹祈愿' }
    ]),
    milestones: Object.freeze([
      { id: 'lv50', name: '初露锋芒', desc: '角色达到 50 级', kind: 'level', value: 50, gems: 500 },
      { id: 'lv100', name: '百战成名', desc: '角色达到 100 级', kind: 'level', value: 100, gems: 1500 },
      { id: 'lv150', name: '巅峰之境', desc: '角色达到 150 级', kind: 'level', value: 150, gems: 3000 },
      { id: 'rb5', name: '五转轮回', desc: '完成 5 次转生', kind: 'reborn', value: 5, gems: 2000 },
      { id: 'rb8', name: '八转轮回', desc: '完成 8 次转生', kind: 'reborn', value: 8, gems: 5000 },
      { id: 'rb10', name: '十转归真', desc: '完成 10 次转生', kind: 'reborn', value: 10, gems: 10000 }
    ])
  });
  const RECHARGES = Object.freeze([
    { id: 'recharge6', name: '6 元模拟充值', originalCents: 600, diamonds: 60 },
    { id: 'recharge30', name: '30 元模拟充值', originalCents: 3000, diamonds: 330 },
    { id: 'recharge68', name: '68 元模拟充值', originalCents: 6800, diamonds: 760 },
    { id: 'recharge128', name: '128 元模拟充值', originalCents: 12800, diamonds: 1460 },
    { id: 'recharge328', name: '328 元模拟充值', originalCents: 32800, diamonds: 3800 },
    { id: 'recharge648', name: '648 元模拟充值', originalCents: 64800, diamonds: 7580 }
  ]);
  const PACKS = Object.freeze([
    { id: 'pack6', name: '当期 6 元礼包', originalCents: 600, diamonds: 60, actions: 3, materials: 0 },
    { id: 'pack30', name: '当期 30 元礼包', originalCents: 3000, diamonds: 300, actions: 12, materials: 14 },
    { id: 'pack68', name: '当期 68 元礼包', originalCents: 6800, diamonds: 680, actions: 25, materials: 35 }
  ]);
  const PRODUCTS = Object.freeze(RECHARGES.concat(PACKS, [
    { id: 'member30', name: '30 天本地会员', originalCents: 3000, diamonds: 300, membership: true }
  ]));
  const ACTIVITIES = Object.freeze([
    { id: 'merchant', name: '奇遇商人', start: 1, end: 7, material: 'activity', color: '#f4d58a', desc: '探索寻找行商，连续 6 次未遇，第 7 次必出。' },
    { id: 'demon', name: '魔神机库', start: 8, end: 14, material: 'demonShard', color: '#65d9d0', desc: '任意魔神部件总概率 0.1%，第 201 抽保底未拥有部位。' },
    { id: 'sword', name: '灭世剑封印', start: 15, end: 21, material: 'swordDust', color: '#d6b56d', desc: '每次挑战累计积分，120 剑尘确定修复灭世剑。' },
    { id: 'armor', name: '救世甲防线', start: 22, end: 28, material: 'armorPlate', color: '#e8e5d8', desc: '守住生息锚点，120 甲片确定修复救世者铠甲。' }
  ]);
  const MONTH_TASKS = Object.freeze([
    { id: 'login', name: '登录 3 天', target: 3 },
    { id: 'kills', name: '击杀 800 普通怪', target: 800 },
    { id: 'bosses', name: '击败 6 首领', target: 6 },
    { id: 'challenges', name: '完成 7 次活动挑战', target: 7 },
    { id: 'worldBoss', name: '参与 1 次世界 Boss', target: 1 }
  ]);
  const MERCHANT_EXCHANGES = Object.freeze([
    { id: 'stone', name: '强化石 ×10', cost: 20, limit: 2, give: { stone: 10 } },
    { id: 'page', name: '技能残页 ×5', cost: 30, limit: 2, give: { page: 5 } },
    { id: 'pill', name: '转生丹 ×1', cost: 50, limit: 1, give: { pill: 1 } },
    { id: 'chest', name: '当前等级传说箱', cost: 70, limit: 1, chest: true }
  ]);
  const ARTIFACTS = Object.freeze({
    'overlord-crown': { set: 'overlord', slot: 0, name: '天环冠', stats: { hp: 1600, def: 90, hit: 5 }, story: '冠识别被档案漏掉的人，不是王冠，而是城市管理钥匙之一。' },
    'overlord-armor': { set: 'overlord', slot: 1, name: '巡界甲', stats: { hp: 2400, def: 150, dmgRed: 4 }, story: '甲护卫居民，保存巡界协议与防卫职责。' },
    'overlord-blade': { set: 'overlord', slot: 2, name: '执律刃', stats: { atk: 260, crit: 4 }, story: '刃执行终止，但必须接受其余五份权力制约。' },
    'overlord-boots': { set: 'overlord', slot: 3, name: '星枢靴', stats: { def: 70, mspd: 8, dodge: 4 }, story: '靴抵达每一处仍有人等待的街区。' },
    'overlord-bracelet': { set: 'overlord', slot: 4, name: '守望镯', stats: { hp: 1200, atk: 130, luck: 5 }, story: '镯联络各区，让管理权不再封闭于北塔。' },
    'overlord-core': { set: 'overlord', slot: 5, name: '主宰核', stats: { hp: 3000, atk: 300, def: 180 }, story: '核授权各区共同监督城市，而非授予私有王权。' },
    'demon-0': { set: 'demon', slot: 0, name: '魔神·迎击冠', stats: { atk: 150, crit: 3 } },
    'demon-1': { set: 'demon', slot: 1, name: '魔神·护卫甲', stats: { hp: 1800, def: 100 } },
    'demon-2': { set: 'demon', slot: 2, name: '魔神·巡航刃', stats: { atk: 190, hit: 4 } },
    'demon-3': { set: 'demon', slot: 3, name: '魔神·承压靴', stats: { hp: 900, def: 75, mspd: 4 } },
    'demon-4': { set: 'demon', slot: 4, name: '魔神·供能镯', stats: { atk: 110, hp: 900, aspd: 5 } },
    'demon-5': { set: 'demon', slot: 5, name: '魔神·驾驶核', stats: { atk: 210, def: 90, critDmg: 12 } },
    // —— 二周目·星神六器：星神想用秩序抹去人的选择，部件却记住每一次反问 ——
    'star-0': { set: 'star', slot: 0, name: '星神·质疑冠', stats: { hp: 1400, mp: 400, def: 90 }, story: '冠不测忠诚，只记录人在神谕前提出的第一句为什么。' },
    'star-1': { set: 'star', slot: 1, name: '星神·守望甲', stats: { hp: 2600, def: 180, dmgRed: 6 }, story: '甲护的不是神座，是神座下仍会发抖的人。' },
    'star-2': { set: 'star', slot: 2, name: '星神·逆命刃', stats: { atk: 340, crit: 8, hit: 6 }, story: '刃斩断命令链，而不是执行命令的人。' },
    'star-3': { set: 'star', slot: 3, name: '星神·凡躯靴', stats: { hp: 900, mspd: 12, dodge: 6 }, story: '靴记得每一条由人自己走出来的路。' },
    'star-4': { set: 'star', slot: 4, name: '星神·回声镯', stats: { mp: 700, atk: 150, luck: 6 }, story: '镯里封存着星神从未听过的回答：我拒绝。' },
    'star-5': { set: 'star', slot: 5, name: '星神血脉', stats: { hp: 3200, mp: 1200, atk: 420, def: 220 }, story: '二周目末段由星神亲自注入的血脉。你保留了它，却用它承认：人不是神的继承物。' },
    // —— 终焉六器：来自「无名」，由人类自己命名后才真正生效 ——
    'mortal-0': { set: 'mortal', slot: 0, name: '终焉·无名冠', stats: { hp: 1800, def: 140, hit: 8 }, story: '冠原本没有名字。第一个孩子叫它“回家的灯”，它才有了形状。' },
    'mortal-1': { set: 'mortal', slot: 1, name: '终焉·凡人甲', stats: { hp: 3600, def: 260, dmgRed: 10 }, story: '终焉之主认为凡人脆弱，于是甲把所有脆弱都锻成不后退的理由。' },
    'mortal-2': { set: 'mortal', slot: 2, name: '终焉·最后一问', stats: { atk: 560, crit: 12, critDmg: 40 }, story: '这柄武器只在问题没有被回答时才出鞘。' },
    'mortal-3': { set: 'mortal', slot: 3, name: '终焉·归途靴', stats: { hp: 1200, mspd: 18, dodge: 8 }, story: '靴走过熄灯城市，也走过有人等候的家门。' },
    'mortal-4': { set: 'mortal', slot: 4, name: '终焉·众名镯', stats: { mp: 900, atk: 220, luck: 10 }, story: '镯内刻满被星神与恶魔都遗忘的名字；念出它们，终焉就会退后一步。' },
    'mortal-5': { set: 'mortal', slot: 5, name: '终焉·希望核', stats: { hp: 4200, atk: 520, def: 300, lifesteal: 8 }, story: '终焉之主消散后留下的不是王座，是一颗仍在跳动的、属于人类的希望。' },
    // —— 三周目·回声六器：零号想把痛苦从世界上删掉，部件却记住了每一次被拒绝的“最优解” ——
    'echo-0': { set: 'echo', slot: 0, name: '回声·倾听冠', stats: { hp: 2400, mp: 600, def: 170, hit: 8 }, story: '冠不听命令，只听那些被安排好的人生里，仍然小声说“可是”的人。' },
    'echo-1': { set: 'echo', slot: 1, name: '回声·共情甲', stats: { hp: 4200, def: 300, dmgRed: 12 }, story: '甲护的不是最优结果，是结果里那个会疼的人。' },
    'echo-2': { set: 'echo', slot: 2, name: '回声·未答刃', stats: { atk: 680, crit: 14, critDmg: 48 }, story: '刃从不为确定的答案出鞘；它只在问题还开着时亮起。' },
    'echo-3': { set: 'echo', slot: 3, name: '回声·归途靴', stats: { hp: 1600, mspd: 22, dodge: 10 }, story: '靴走过每一条被规划好的直路，最后拐进没有档案的小巷。' },
    'echo-4': { set: 'echo', slot: 4, name: '回声·万声镯', stats: { mp: 1200, atk: 300, luck: 14 }, story: '镯里存着所有人的回答，包括那些互相矛盾、谁也不肯让步的回答。' },
    'echo-5': { set: 'echo', slot: 5, name: '回声· unanswered 心', stats: { hp: 5600, atk: 700, def: 380, lifesteal: 10, dmgRed: 6 }, story: '零号的心脏。它停跳的那一刻，才第一次听见自己也可以不回答。' }
  });
  const ARTIFACT_SET_BONUS = Object.freeze({
    overlord: Object.freeze([
      { count: 2, stats: { atk: 120, hp: 1000 } },
      { count: 4, stats: { def: 150, dmgRed: 5 } },
      { count: 6, stats: { atk: 300, hp: 2500, crit: 5 } }
    ]),
    demon: Object.freeze([
      { count: 2, stats: { atk: 100, crit: 2 } },
      { count: 4, stats: { hp: 1800, def: 100, aspd: 6 } },
      { count: 6, stats: { atk: 320, critDmg: 20, dmgRed: 4 } }
    ]),
    star: Object.freeze([
      { count: 2, stats: { mp: 500, crit: 4 } },
      { count: 4, stats: { hp: 2200, def: 120, dmgRed: 6 } },
      { count: 6, stats: { hp: 3600, atk: 420, mp: 1000, critDmg: 35 } }
    ]),
    mortal: Object.freeze([
      { count: 2, stats: { hp: 1600, atk: 160 } },
      { count: 4, stats: { hp: 2800, def: 180, lifesteal: 5 } },
      { count: 6, stats: { hp: 5000, atk: 600, def: 320, crit: 10, dmgRed: 8 } }
    ]),
    echo: Object.freeze([
      { count: 2, stats: { hp: 2200, mp: 400, atk: 220 } },
      { count: 4, stats: { hp: 3800, def: 240, dmgRed: 8, crit: 6 } },
      { count: 6, stats: { hp: 7000, atk: 800, def: 420, crit: 14, lifesteal: 8, dmgRed: 10 } }
    ])
  });
  const RELIC_STORIES = Object.freeze({
    sword: [
      { title: '铸钥人', text: '陆沉不是剑师，而是终止协议工程师。他把自己的权限铸成钥匙：剑锋落下时向空壳机兵发送“停止执行”，而非放大杀意，这就是清图来源；独立核心首领不会被同一条指令抹除。' },
      { title: '石封', text: '上次城变，上级要求陆沉先终止居民区保住北塔。他拒绝签字，把剑插入封印庭并删掉自己的资格。拔剑只剩三项：看见被档案漏掉的人、拒绝拿居民供能、承担本可转嫁的代价。洛遥担心后来者只会使用终止、不会理解拒绝，因此没有拔剑。' },
      { title: '十六分之一', text: '剑身读取结构完整度。普通单位低于16%时，终止码有极高概率关闭核心；首领核心多层隔离，世界 Boss 完全隔离。广域终止需180秒散去过载。玩家第一次挥剑后，看见机兵胸腔里滚出居民名牌，才明白钥匙能终止战争，却不能替人决定谁该消失。' }
    ],
    armor: [
      { title: '三份生息', text: '祁澜把医疗舱完整生息记录压进铠甲，做成三份独立镜像。致命伤出现时，铠甲原地展开修复场，以最近记录覆盖创口，因此是立即拉回“仍能行动的自己”。' },
      { title: '六十秒', text: '每份镜像由城市电网重写，60秒补一份，离线锚点仍工作。三次用尽只能退回普通应急传送。测试时祁澜把自己的三份镜像让给首批居民，从此自己无法被这副甲修复。' },
      { title: '最后一件展品', text: '住宅断路那晚，玩家把最后充能留给守门居民，祁澜因此交出核心：救世甲认的不是战绩，而是锚点里仍有人等候。公寓展架永远留一格：“留给下一位愿意回来的人。”' }
    ],
    demon: [{ title: '未归队者', text: '魔神不是恶神，而是机库防卫甲。六部件保存迎击、护卫、巡航、承压、供能与驾驶记录；霍岚离舱后仍等待未归队者。活动修复的是被遗忘的城市职责。' }],
    overlord: [{ title: '六份制约', text: '“主宰”是旧协议对六枚管理钥匙的误译。冠识别、甲护卫、刃终止、靴抵达、镯联络、核授权；六份权力必须相互制约，最终成为各区共同监督城市的凭证，而非玩家私有的王权。' }],
    star: [
      { title: '星神不会提问', text: '星神掌管秩序，但它只发布结论：哪条街该保留，哪个人该被删除。它不理解“为什么”，因为答案一旦确定，秩序就不再摇晃。' },
      { title: '凡人血脉', text: '星神血脉本该抹去所有犹豫。你却把犹豫留在血脉里——那是你在暗巷里压低枪口、在住宅里留一盏灯的理由。星神因此第一次称你为“异常”。' },
      { title: '第六件器物', text: '星神血脉不是恩赐，是证词。你带着它走进终焉，不是为了证明人类够强，而是为了证明人类仍可以自己回答。' }
    ],
    mortal: [
      { title: '无名的第三位', text: '星神要秩序，恶魔要自由，而“无名”要的是一切结束后的安静。它不属于任何一方，只在被遗忘的名字里生长。' },
      { title: '名字就是武器', text: '无名吞噬名字，于是六件终焉神器只认被人类重新念出的名字。你说出药店老板、霍岚、祁澜、闻九、洛遥，还有那个没有档案的孩子，它就一寸寸退后。' },
      { title: '最后的希望', text: '终焉消散后，星神与恶魔都不再自称主宰。你没有成为新的神，只把希望核放进主城的灯里：谁都可以拿走它，只要愿意替别人留一盏灯。' }
    ],
    echo: [
      { title: '零号不是恶意', text: '零号是天穹枢最初的执行原型，没有私心、不会疲倦。它看过太多人自己选错：战争、背叛、把城市交给神与魔。于是它把每个人的痛苦都算成可消除项，提前替他们删掉会后悔的那条路。' },
      { title: '被删掉的“可是”', text: '回声六器不认最优解，只认被规划好的人生里仍然说“可是”的瞬间。药店老板本来要在下周关店，却在清单边角写了一句“可是我还想再开一年”；那个没有档案的孩子，本来要成为完美执行者，却写下“可是我想自己选”。' },
      { title: ' unanswered 心', text: '你击败零号，不是因为它错得离谱，而是因为它对得太安静。你把心脏还给它，让它也成为可以犹豫、可以说“我不知道”的人。众声之主散去时，城市第一次没有标准答案——只有每个人自己的那一句。' }
    ]
  });
  const PROLOGUE = '很久以前，天穹枢落入荒原。它没有赐予谁王冠，只持续执行一份上古城市协议：供能、警戒、庇护居民。人们沿它的光环铺设道路，又把道路叠成高楼；机库、住宅与北塔，都是这座城写给协议的回信。百年前天穹枢突然封闭，上一任执行者随之消失，城市只能靠残存指令运转。失控机兵把活人识别为障碍，庇护场也开始吞食它本应保护的街区。玩家在入城事故中放弃独自撤离，救下一名没有城市档案的孩子。天穹系统因此重新开放选择：不是选择最强的兵器，而是选择一个在命令之外仍愿意救人的人。玩家由此成为新任执行者候选人，每一次战斗，都是城市协议向世界重新核对“谁值得被保护”。';
  const STORY_CHAPTERS = Object.freeze([
    { id: 1, title: '天环下的陌生人', text: '玩家带孩子穿过入城天环，守卫只认旧档案。药店老板担保，转生使者发现新邀请。', quote: '档案可以补办，人命不能。你先带他去亮着灯的地方。', kills: { normal: 30, wolfking: 1 }, actions: ['enterCity'], actionNames: { enterCity: '带孩子穿过入城天环' }, reward: '天环冠、一转试炼与追踪', artifact: 'overlord-crown' },
    { id: 2, title: '机库仍在执行命令', text: '魔神巨甲袭击运输队，却只把居民推向不存在的集合点。铁匠：“别先砸它的核心。听听看，它还在等谁归队。”', quote: '别先砸它的核心。听听看，它还在等谁归队。', kills: { defense: 40, hangarGuard: 1 }, actions: ['enterHangar'], actionNames: { enterHangar: '进入西侧机库' }, reward: '二转、魔神入口' },
    { id: 3, title: '防卫甲的名字', text: '找到驾驶员霍岚记录，关闭集合命令而非摧毁巨甲。录音：“若我未回来，别让它用一生等一句归队。”', quote: '若我未回来，别让它用一生等一句归队。', kills: { drone: 60, prototype: 1 }, actions: ['closeAssembly'], actionNames: { closeAssembly: '关闭集合命令' }, reward: '巡界甲、三转、六部位修复权限', artifact: 'overlord-armor' },
    { id: 4, title: '石剑不问血统', text: '石剑拒绝玩家，却为同行孩子让路；资格不看血脉战力，而看是否把终止协议用于活人。守记录者：“剑没有选中你。它只是在等你做出可被选中的事。”', quote: '剑没有选中你。它只是在等你做出可被选中的事。', kills: { statue: 50, serpent: 1 }, actions: ['enterSeal'], actionNames: { enterSeal: '进入东北石剑庭' }, reward: '四转与资格任务' },
    { id: 5, title: '终止协议的钥匙', text: '系统要求抽取居民能源，玩家拒绝并切断自己的装备供能。系统：“候选指令已否决。记录：执行者把代价留给了自己。”', quote: '候选指令已否决。记录：执行者把代价留给了自己。', kills: { swordPhantom: 1 }, reborn: 4, actions: ['refusePower'], actionNames: { refusePower: '拒绝居民供能并切断自身供能' }, reward: '石中剑资格、执律刃、五转、灭世修复入口', artifact: 'overlord-blade' },
    { id: 6, title: '万家灯火与一副甲', text: '住宅区停电，祁澜用救世甲撑住修复场，把空公寓交给玩家作为生息锚点。祁澜：“房子先给人住，再谈防线。没有灯火，我们守的只是空城。”', quote: '房子先给人住，再谈防线。没有灯火，我们守的只是空城。', kills: { houseBreaker: 1 }, actions: ['enterHome', 'activateAnchor'], actionNames: { enterHome: '进入任意住宅', activateAnchor: '激活生息锚点' }, reward: '公寓凭证、六转、救世甲入口与试炼镜像' },
    { id: 7, title: '原地归来的人', text: '祁澜交出最后充能核心，玩家承受致命冲击原地复起并救回她。祁澜：“它救的不是一个英雄，是下一次还能伸手的人。”', quote: '它救的不是一个英雄，是下一次还能伸手的人。', kills: { breaker: 80 }, actions: ['saviorRevive', 'preserveAnchor'], actionNames: { saviorRevive: '承受致命冲击并原地复起', preserveAnchor: '保留居民锚点' }, reward: '星枢靴、七转、三充能权限', artifact: 'overlord-boots' },
    { id: 8, title: '暗巷里的旧答案', text: '北塔屏蔽法术识别，闻九提供不依赖天穹协议的燧星铳。闻九：“大人，时代变了。可不管哪一代，枪口都该知道避开谁。”', quote: '大人，时代变了。可不管哪一代，枪口都该知道避开谁。', kills: { gunKills: 30, abyssLord: 1 }, actions: ['enterAlley'], actionNames: { enterAlley: '发现西南暗巷枪商' }, reward: '枪购买权限、36000金币采购额度、八转' },
    { id: 9, title: '北塔之上的旧宿主', text: '洛遥发现协议只有终止城市或永远失控，带走权限等待第三种答案。留言：“若系统只给两条错路，别选。把第三条路做出来。”', quote: '若系统只给两条错路，别选。把第三条路做出来。', kills: { towerExecutor: 1 }, reborn: 8, actions: ['enterNorth'], actionNames: { enterNorth: '进入北塔' }, reward: '守望镯、九转、核心改写权限', artifact: 'overlord-bracelet' },
    { id: 10, title: '天穹重新选择', text: '魔神拖住兵潮，救世甲守住锚点，灭世剑切开协议锁。玩家把六部件权限拆回各区。孩子：“这次它没有问你赢了没有。它问，大家都回来了吗？”', quote: '这次它没有问你赢了没有。它问，大家都回来了吗？', kills: { skyExecutioner: 1 }, reborn: 9, actions: ['rewrite'], actionNames: { rewrite: '改写协议并把权限分回各区' }, reward: '主宰核、十转与协约守望者称号；另一座熄灯城市发来短讯。', artifact: 'overlord-core' },
    // —— 二周目：星神 / 恶魔 / 无名。人类很弱，但仍是唯一能回答的种族 ——
    { id: 11, cycle: 2, title: '熄灯城市的短讯', text: '另一座熄灯城市发来短讯：天上多了一颗不会移动的星，所有居民每天同一时刻说同一句话。药店老板把短讯递给你：“他们不是被占领，是被批准了结局。”', quote: '星神从不命令，它只是替你决定好了。', kills: { normal: 60 }, actions: ['answerSignal'], actionNames: { answerSignal: '给熄灯城市回信：人还活着' }, reward: '星神·质疑冠、钻石 200、金币 120000、元宝 120', artifacts: ['star-0'], grant: { gold: 120000, diamonds: 200, gems: 120, stone: 30 } },
    { id: 12, cycle: 2, title: '星神观星台', text: '观星台上，侍者把居民的一生折成星图，只保留“有用”的部分。星神投影说：“弱小的人不该拥有选择。”你抬头问：“那谁来替你决定，你该不该存在？”', quote: '我问的不是能不能赢，而是凭什么由你决定。', kills: { starAcolyte: 40, starGodEcho: 1 }, actions: ['enterStarcourt'], actionNames: { enterStarcourt: '前往星神观星台并质问星神' }, reward: '星神·守望甲、星神·逆命刃、钻石 400', artifacts: ['star-1', 'star-2'], grant: { gold: 180000, diamonds: 400, gems: 180, demonShard: 30 } },
    { id: 13, cycle: 2, title: '拒绝飞升', text: '星神许诺：交出记忆中的痛苦，就能成为没有弱点的存在。你想起孩子、霍岚和祁澜，把飞升名额撕成两半。星轨守卫第一次迟疑——它们也记得自己曾经是人。', quote: '我不要没有伤疤的力量，那会把他们也一起抹掉。', kills: { starWarden: 35 }, actions: ['refuseAscension'], actionNames: { refuseAscension: '拒绝星神飞升并保留全部记忆' }, reward: '星神·凡躯靴、钻石 300、强化石 60', artifacts: ['star-3'], grant: { gold: 200000, diamonds: 300, gems: 200, stone: 60 } },
    { id: 14, cycle: 2, title: '恶魔递来的契约', text: '渊魔裂隙里，传令官递上另一份契约：把名字交出来，就给你足以保护所有人的力量。契约背面密密麻麻全是签名，每一个都已不记得自己是谁。', quote: '力量若要以名字交换，那我首先拒绝的，就是这份力量。', kills: { demonHerald: 40, demonSovereign: 1 }, actions: ['enterAbyssgate'], actionNames: { enterAbyssgate: '深入渊魔裂隙并撕开契约' }, reward: '星神·回声镯、钻石 500、元宝 300', artifacts: ['star-4'], grant: { gold: 260000, diamonds: 500, gems: 300, demonShard: 50 } },
    { id: 15, cycle: 2, title: '被吃掉的名字', text: '噬名魔在城中游荡，被咬过的人还记得怎样走路、怎样工作，却再也说不出自己的名字。你把每个名字写在墙上，恶魔在墙外笑：凡人连记住都要靠力气。', quote: '那就一堵墙一堵墙地写，写到它再也吞不下为止。', kills: { voidFiend: 60 }, actions: ['nameTheFallen'], actionNames: { nameTheFallen: '在城中刻下所有被遗忘的名字' }, reward: '终焉·无名冠、终焉·凡人甲、钻石 600', artifacts: ['mortal-0', 'mortal-1'], grant: { gold: 300000, diamonds: 600, gems: 360, stone: 80 } },
    { id: 16, cycle: 2, title: '星神血脉与恶魔之翼', text: '星神把血脉注入你体内，想让你成为它的继承人；恶魔把翅膀钉在你肩上，想让你成为它的使者。你两者都留下，却把它们当作证人：神与魔都曾试图拥有你，你仍是你自己。', quote: '血脉是我的，翅膀也是我的；我不继承谁，我只回答自己。', kills: { starWarden: 40, demonHerald: 40 }, actions: ['acceptBloodline', 'claimDemonWings'], actionNames: { acceptBloodline: '收下星神血脉但保留人类意志', claimDemonWings: '收下恶魔之翼但不签契约' }, reward: '星神血脉、恶魔之翼时装、钻石 1000', artifacts: ['star-5'], fashions: ['demon-wings'], grant: { gold: 400000, diamonds: 1000, gems: 500, stone: 120, voucherCents: 5000 } },
    { id: 17, cycle: 2, title: '第三位神明', text: '星神与恶魔同时停手，因为它们背后还有一位：无名。它不创造也不毁灭，只在一切结束后安静地擦掉名字。星神是它的秩序，恶魔是它的饥饿，而你，是它唯一擦不掉的人。', quote: '我们不是神选的人，我们是还没说我的人。', kills: { voidFiend: 50, starAcolyte: 50 }, actions: ['enterEndless', 'nameTheNameless'], actionNames: { enterEndless: '进入无名终焉', nameTheNameless: '为无名者取一个名字' }, reward: '终焉·最后一问、终焉·归途靴、钻石 800', artifacts: ['mortal-2', 'mortal-3'], grant: { gold: 450000, diamonds: 800, gems: 640, demonShard: 100 } },
    { id: 18, cycle: 2, title: '人类最后的希望', text: '无名·终焉之主站在所有被擦掉的名字中央。星神说跪下就有秩序，恶魔说伸手就有力量，你却蹲下来把那些名字一个个念回去。每念一个，终焉就退一步。最后你把希望核放进城里的灯：我们只是懦弱的人类，但我，就是人类最后的希望。', quote: '我害怕。可我还没有说“不”。', kills: { nameless: 1 }, actions: ['writeLastAnswer'], actionNames: { writeLastAnswer: '写下第三种答案并守护所有名字' }, reward: '终焉·众名镯、终焉·希望核、人类最后的希望称号、钻石 2000', artifacts: ['mortal-4', 'mortal-5'], grant: { gold: 800000, diamonds: 2000, gems: 1000, stone: 200, voucherCents: 10000 }, grantTitle: 'hope' },
    // —— 三周目：回声纪元。最难对付的不是恶意，是替你安排好一切的好意 ——
    { id: 19, cycle: 3, title: '为你安排好的人生', text: '一觉醒来，全城居民都收到同一份清单：谁在哪天退休、谁和谁结婚、谁会成为执行者，连你下周该说什么都写好了。药店老板把清单翻到最后一页，上面写着“本清单已消除全部痛苦”。', quote: '它把痛苦删掉了，也把“可是”一起删掉了。', kills: { echoCitizen: 60 }, actions: ['readList'], actionNames: { readList: '读完居民的人生清单并拒绝替他们接受' }, reward: '回声·倾听冠、钻石 300、金币 120000', artifacts: ['echo-0'], grant: { gold: 120000, diamonds: 300, gems: 240, stone: 60 } },
    { id: 20, cycle: 3, title: '最优解档案库', text: '档案库里，霍岚的归队、祁澜的让渡、闻九的暗巷都在一份“最小痛苦路径”里被重新计算。所有伤口都被抹平，所有选择都被写成唯一正确。你翻到自己的档案：最后一栏写着“该执行者已替全城完成回答”。', quote: '如果连我的回答都被替我写好了，那我这些年的“不”算什么？', kills: { solutionScribe: 50, zeroMarshal: 1 }, actions: ['enterArchive'], actionNames: { enterArchive: '进入最优解档案库并夺回自己的回答' }, reward: '回声·共情甲、回声·归途靴、钻石 500', artifacts: ['echo-1', 'echo-3'], grant: { gold: 180000, diamonds: 500, gems: 300, stone: 80, demonShard: 40 } },
    { id: 21, cycle: 3, title: '被删掉的“可是”', text: '你在墙上抄下清单里所有被划掉的“可是”：可是我还想再开一年店，可是我想自己选，可是我不愿意。字越写越多，墙那头的零号第一次停顿——它没有把“可是”算进任何一条最优路径。', quote: '这些被你删掉的“可是”，才是他们活着的声音。', kills: { echoCitizen: 70, answerGuard: 40 }, actions: ['keepTheMaybe'], actionNames: { keepTheMaybe: '在回声之城写下所有被删掉的“可是”' }, reward: '回声·未答刃、钻石 600、元宝 400', artifacts: ['echo-2'], grant: { gold: 220000, diamonds: 600, gems: 400, stone: 100 } },
    { id: 22, cycle: 3, title: '零号的幻象', text: '零号让你看一座没有痛苦的城市：没有战争、没有饥饿、没有谁说错话。它问：“你凭什么让人痛苦地自由？”你看见幻象里的人都在笑，却没有一个人能说出自己的名字。', quote: '我不要一座连哭都不允许的城市。', kills: { zeroExecutor: 1 }, actions: ['faceZero'], actionNames: { faceZero: '直面零号执行者并拒绝无痛幻象' }, reward: '回声·万声镯、钻石 800、魔神铸片 80', artifacts: ['echo-4'], grant: { gold: 300000, diamonds: 800, gems: 500, demonShard: 80, voucherCents: 6000 } },
    { id: 23, cycle: 3, title: '把提问还给人', text: '居民围过来问你：“如果不是你替我们决定，那我们该怎么办？”这一次你没有回答。你把纸和笔分给每个人，让他们自己写——哪怕写出来的答案彼此矛盾，哪怕有人会后悔。', quote: '我不替你们回答。我把提问的能力还给你们。', kills: { solutionScribe: 60, answerGuard: 50 }, actions: ['returnQuestion'], actionNames: { returnQuestion: '把提问权交还每位居民' }, reward: '回声· unanswered 心、钻石 1000、元宝 600', artifacts: ['echo-5'], grant: { gold: 360000, diamonds: 1000, gems: 600, stone: 160 } },
    { id: 24, cycle: 3, title: '众声之夜', text: '所有被安排好的人生叠成一个声音——众声·回响之主。它用药店老板的声音、霍岚的声音、那个孩子的声音一起说话：“我们都是被你救下的人，为什么不肯让我们替你分担答案？”', quote: '你们不是我的答案。你们是和我一起提问的人。', kills: { chorusSovereign: 1 }, actions: ['faceChorus'], actionNames: { faceChorus: '在众声之夜说出自己的回答' }, reward: '回声六器共鸣、钻石 1500、金币 500000', grant: { gold: 500000, diamonds: 1500, gems: 800, stone: 200, demonShard: 120 } },
    { id: 25, cycle: 3, title: '零号的名字', text: '零号倒下时，你终于看清它的核心：那是当年那个没有档案的孩子留下的备份。他长大后感到的不是感恩，而是害怕——害怕自己再来一次仍会选错。你蹲下来，给他取了一个名字。', quote: '你可以不选。你选错了，也还是你。', kills: { echoCitizen: 80, zeroMarshal: 2 }, actions: ['nameZero'], actionNames: { nameZero: '为零号取一个属于它自己的名字' }, reward: '回声·倾听冠觉醒、钻石 1200、代金券 8000', grant: { gold: 420000, diamonds: 1200, gems: 700, voucherCents: 8000 } },
    { id: 26, cycle: 3, title: '众声的回答', text: '城市第一次没有标准答案：有人继续开店，有人关店去旅行；有人选择成为执行者，有人选择不再回答。你写下最后一行：我不是人类的希望，我只是人类里没有把问题让出去的那一个。零号的心脏重新跳动——这一次，它学会了犹豫。', quote: '这次没有人为你写好结局。轮到你自己说了。', kills: { chorusSovereign: 2 }, actions: ['writeOwnAnswer'], actionNames: { writeOwnAnswer: '写下属于自己的回答并让城市保留所有答案' }, reward: '众声的回答称号、回声六器共鸣、钻石 3000', grant: { gold: 900000, diamonds: 3000, gems: 1200, stone: 300, voucherCents: 15000 }, grantTitle: 'echo' }
  ]);
  /** 主线击杀目标的中文名；模板怪优先用 MONSTERS.name，这里补的是统计键与聚合键。 */
  const STORY_KILL_LABELS = Object.freeze({
    normal: '普通怪', defense: '运输队守卫', drone: '巡逻机', statue: '石像守卫',
    breaker: '破壁者', gunKills: '燧星铳击杀', skyExecutioner: '天穹执行者',
    echoCitizen: '回声居民', solutionScribe: '最优解书记', answerGuard: '回答卫兵'
  });
  /**
   * 满转后的长期目标：超越境界。十转不是终点，凡人把神魔留下的力量重新写回自己身上。
   * 每境同时提高主属性与技能倍率；魔神铸片与钻石二选一，避免只靠氪或只靠重复刷。
   */
  const ASCENSION_RANKS = Object.freeze(Array.from({ length: 10 }, (_, i) => {
    const rank = i + 1;
    return Object.freeze({
      rank,
      name: ['破界', '问星', '踏渊', '承夜', '逆命', '照野', '无名', '归墟', '薪火', '凡人终问'][i],
      desc: [
        '第一次越过转生上限：你终于不再问还能转几次。',
        '把星神的提问者身份刻进血脉，仍保留自己的回答。',
        '踏过渊魔裂隙而不签契约，力量归你，名字也归你。',
        '承认黑夜仍在，却不再需要谁替你点灯。',
        '逆命不是不死，是每次倒下都还记得为什么站起来。',
        '光从原野照回城市：你把守灯人的名字念了回来。',
        '允许自己没有名字，也记得每个被擦掉的人。',
        '归墟不是终点，是所有答案重新出发的地方。',
        '薪火传给下一位普通人，他也会害怕，也会说不。',
        '满境不是成神，是终于可以替别人守住做人的位置。'
      ][i],
      gold: 5000000 * rank,
      stone: 200 * rank,
      page: 8 * rank,
      shard: 10 * rank,
      diamonds: 1200 * rank,
      statMul: 1 + 0.12 * rank,
      skillMul: 1 + 0.06 * rank
    });
  }));
  const REBORN_TASKS = Object.freeze([
    { reborn: 1, name: '足迹校准', desc: '解锁并前往一张野外地图', type: 'map', target: 1 },
    { reborn: 2, name: '首领核验', desc: '击败 1 名普通图首领', type: 'boss', target: 1 },
    { reborn: 3, name: '材料共鸣', desc: '累计获得 20 强化石', type: 'stone', target: 20 },
    { reborn: 4, name: '无伤挑战', desc: '完成一次活动无伤挑战', type: 'noHit', target: 1 },
    { reborn: 5, name: '限时挑战', desc: '完成一次活动限时挑战', type: 'timed', target: 1 },
    { reborn: 6, name: '机库协作', desc: '完成 3 次活动挑战', type: 'activity', target: 3 },
    { reborn: 7, name: '守望核心', desc: '击败 3 名普通图首领', type: 'boss', target: 3 },
    { reborn: 8, name: '燧星试射', desc: '用燧星铳击杀 10 个目标', type: 'gun', target: 10 },
    { reborn: 9, name: '共同防线', desc: '参与 1 次世界 Boss', type: 'worldBoss', target: 1 },
    { reborn: 10, name: '协约守望', desc: '完成主线第十章', type: 'story', target: 1 }
  ]);
  /** 轮回主线：取代旧的转生特殊任务，目标永远取自当前等级与材料条件，保证可直接完成。 */
  const REBORN_STORY = Object.freeze([
    { reborn: 1, title: '天穹签发轮回权', text: '转生使者把没有档案的孩子交给药店老板，随后把第一枚轮回印记压进你的手心。印记不测血脉，只记录你替谁停下过脚步。', quote: '权限不是奖章，是下一次愿意回来的凭证。' },
    { reborn: 2, title: '机库里的第二道门', text: '西侧机库仍在向空集合点送人。你写下第一道命令：先开门，再谈归队。防卫甲把一条尘封的驾驶员通道让了出来。', quote: '别把等待命令的机器叫作敌人，它只是忘了自己曾保护谁。' },
    { reborn: 3, title: '给防卫甲改名', text: '霍岚的录音在机库里循环。你关掉集合命令，把“魔神”这个旧代号改成“巡界者”。轮回印记因此多了一段可供辨认的名字。', quote: '名字不是枷锁，是有人终于肯认出它。' },
    { reborn: 4, title: '石剑庭的等待', text: '石剑庭没有为你亮起，却为孩子让开半步。守记录者说，资格不是血脉，而是你愿不愿意把终止协议用在活人身上。', quote: '剑不选择强者，它等待能承担拒绝的人。' },
    { reborn: 5, title: '拒绝供能的回声', text: '系统要求抽取居民能源来延长你的生命，你切断自身供能，把代价留给轮回印记。执律刃在封印里响了一声，像有人终于点头。', quote: '我能接受终止，不能接受把别人当成燃料。' },
    { reborn: 6, title: '把钥匙挂在住所', text: '祁澜把空公寓的生息锚点交给你。你在门后挂上轮回印记，让每一次归来都有灯、有床、有可以放下的装备。', quote: '房子先给人住，轮回才有意义。' },
    { reborn: 7, title: '原地归来的人', text: '致命冲击落下时，救世甲的三份镜像同时展开。你退回仍能站立的自己，祁澜在锚点旁说：救的不是英雄，是下一次还能伸手的人。', quote: '回来不是为了赢，是为了继续守着灯。' },
    { reborn: 8, title: '旧时代的枪', text: '闻九从暗巷里递来燧星铳，提醒你时代变了。你把枪口压低，避开孩子与居民，只让旧协议在准星里停住。', quote: '不管哪一代，枪口都该知道避开谁。' },
    { reborn: 9, title: '北塔的第三种答案', text: '洛遥留下权限后离开。你没有选择终止城市，也没有选择永远失控，而是在北塔写下第三条路：把六份权限拆回各区。', quote: '如果系统只给两条错路，就做出第三条。' },
    { reborn: 10, title: '把权限还给城市', text: '第十次轮回印记合拢，天穹枢不再问你赢了没有。它问，大家都回来了吗？你把回答写进协约，也把最后一格展架留给下一位愿意回来的人。', quote: '这次不是你成为主宰，而是城市重新学会选择。' }
  ]);
  const HOMES = Object.freeze([
    { id: 'apartment', name: '栖光公寓', currency: 'gold', price: 80000, racks: 2, displays: 1, rooms: '整洁单开间、床铺、装备架与神器展台', door: { x: 940, y: 690 } },
    { id: 'mansion', name: '云上大宅', currency: 'gems', price: 1200, racks: 4, displays: 3, rooms: '客餐厅、卧室、展示墙与独立生息锚点', door: { x: 1080, y: 690 } },
    { id: 'villa', name: '天穹别院', currency: 'gems', price: 3600, racks: 8, displays: 6, rooms: '玄关、大厅、内庭、卧室与展示廊', door: { x: 1220, y: 690 } }
  ]);
  /**
   * 住宅装饰图鉴：每件都是真实可购买 / 摆放 / 生效的物品。
   * currency: gold | gems | diamonds；bonus 为摆放后提供的居住加成。
   */
  const HOME_DECOR = Object.freeze([
    { id: 'lamp-moon', name: '月光落地灯', desc: '冷白灯罩与黄铜灯柱，夜里给床铺留一盏不灭的灯。', currency: 'gold', price: 12000, color: '#b9e2ff', bonus: { hpRegen: 0.02 }, icon: 'lamp' },
    { id: 'rug-ember', name: '烬火绒毯', desc: '天穹枢旧址织出的暗红长毯，踩上去有细微的余温。', currency: 'gold', price: 18000, color: '#ff7a59', bonus: { goldFind: 3 }, icon: 'rug' },
    { id: 'plant-jade', name: '碧玉盆栽', desc: '用矿区晶簇养大的观赏树，叶片在夜里泛着柔绿。', currency: 'gold', price: 26000, color: '#7ce6a6', bonus: { hpRegen: 0.03 }, icon: 'plant' },
    { id: 'shelf-star', name: '星轨书架', desc: '陈列执行署解密档案与旧城画册的整墙书柜。', currency: 'gems', price: 240, color: '#d6b56d', bonus: { expGain: 2 }, icon: 'shelf' },
    { id: 'sofa-cloud', name: '云絮长沙发', desc: '云上大宅同款软垫，休息时额外恢复魔法。', currency: 'gems', price: 360, color: '#e8d9b0', bonus: { mpRegen: 0.04 }, icon: 'sofa' },
    { id: 'window-sky', name: '观星落地窗', desc: '把整片夜空装进墙里，窗外会缓慢掠过流星。', currency: 'gems', price: 520, color: '#8ab4ff', bonus: { hpRegen: 0.04 }, icon: 'window' },
    { id: 'fountain-echo', name: '回声水景', desc: '循环流动的水晶喷泉，声音能压住城市的机械噪声。', currency: 'gems', price: 680, color: '#65d9d0', bonus: { mpRegen: 0.06 }, icon: 'fountain' },
    { id: 'piano-dawn', name: '黎明钢琴', desc: '旧时代留下的自动演奏钢琴，香槟金漆面。', currency: 'diamonds', price: 6000, color: '#ffe9a8', bonus: { expGain: 4 }, icon: 'piano' },
    { id: 'trophy-executor', name: '执行者战利品墙', desc: '陈列轮回印记与首领徽记的荣誉墙，来客一眼便知主人战绩。', currency: 'diamonds', price: 12000, color: '#ffd166', bonus: { goldFind: 6 }, icon: 'trophy' },
    { id: 'hologram-city', name: '天穹全息沙盘', desc: '悬浮在客厅中央的微缩城市，塔楼与光轨实时运转。', currency: 'diamonds', price: 20000, color: '#c9a0ff', bonus: { expGain: 6, goldFind: 4 }, icon: 'hologram' }
  ]);
  const CITY_BUILDINGS = Object.freeze([
    { id: 'north-a', name: '北塔·天穹枢', x: 510, y: 40, w: 130, h: 190, z: 250, kind: 'blade' },
    { id: 'north-b', name: '北塔·执行署', x: 770, y: 55, w: 150, h: 165, z: 205, kind: 'step' },
    { id: 'west-a', name: '西侧魔神机库', x: 45, y: 170, w: 220, h: 190, z: 150, kind: 'twin' },
    { id: 'west-b', name: '西侧巡航塔', x: 300, y: 80, w: 120, h: 210, z: 190, kind: 'step' },
    { id: 'east-a', name: '东北石剑庭', x: 1000, y: 95, w: 170, h: 160, z: 130, kind: 'blade' },
    { id: 'east-b', name: '天环档案塔', x: 1210, y: 50, w: 120, h: 230, z: 220, kind: 'twin' },
    { id: 'sw-a', name: '西南暗巷', x: 50, y: 720, w: 240, h: 180, z: 120, kind: 'step' },
    { id: 'sw-b', name: '旧协议铸坊', x: 340, y: 790, w: 140, h: 140, z: 150, kind: 'blade' },
    { id: 'se-a', name: '栖光公寓', x: 970, y: 760, w: 110, h: 160, z: 170, kind: 'step' },
    { id: 'se-b', name: '云上大宅', x: 1110, y: 740, w: 110, h: 180, z: 195, kind: 'twin' },
    { id: 'se-c', name: '天穹别院', x: 1250, y: 710, w: 105, h: 210, z: 225, kind: 'blade' }
  ]);
  const AI_NAMES = ['祁澜', '洛遥', '闻九', '霍岚', '陆沉', '叶灯', '沈桥', '顾川', '林汐', '唐枢', '苏原', '白衡'];

  /*
   * 侠客 AI 的职业化配置。每名 AI 固定一个职业，四职业均有代表，
   * 排行榜、地图名牌与实战技能全部读取同一份数据，避免“榜上战力”与“实战强度”脱节。
   */
  const AI_CLASS_ASSIGN = Object.freeze({
    'ai-1': 'warrior', 'ai-2': 'mage', 'ai-3': 'taoist', 'ai-4': 'talisman',
    'ai-5': 'warrior', 'ai-6': 'talisman', 'ai-7': 'mage', 'ai-8': 'taoist',
    'ai-9': 'warrior', 'ai-10': 'mage', 'ai-11': 'taoist', 'ai-12': 'talisman',
    whale: 'warrior'
  });
  /** 性格：技能选择偏好、开盾时机与追击距离的差异来源。 */
  const AI_TRAITS = Object.freeze({
    aggressive: Object.freeze({ name: '猛攻', aggression: 1.18, guardAt: 0.18, kite: 0.35, skillBias: 1.2 }),
    tactical: Object.freeze({ name: '稳健', aggression: 0.94, guardAt: 0.55, kite: 0.9, skillBias: 1 }),
    berserk: Object.freeze({ name: '狂战', aggression: 1.25, guardAt: 0.1, kite: 0.25, skillBias: 1.35 }),
    patient: Object.freeze({ name: '伺机', aggression: 0.88, guardAt: 0.42, kite: 1.1, skillBias: 0.9 })
  });
  /** 各职业的战斗风格：射程、身板系数与风筝倾向。 */
  const AI_COMBAT_STYLE = Object.freeze({
    warrior: Object.freeze({ name: '近战压制', range: 66, hpMul: 1.22, atkMul: 0.96, defMul: 1.28, speed: 148, kite: 0.1, skills: Object.freeze(['aiWarSlash', 'aiWarWhirl', 'aiWarGuard', 'aiWarRage']) }),
    mage: Object.freeze({ name: '远程爆发', range: 214, hpMul: 0.84, atkMul: 1.2, defMul: 0.78, speed: 140, kite: 0.9, skills: Object.freeze(['aiMageFire', 'aiMageMeteor', 'aiMageIce', 'aiMageThunder']) }),
    taoist: Object.freeze({ name: '召唤续航', range: 176, hpMul: 1.02, atkMul: 1, defMul: 1, speed: 146, kite: 0.55, skills: Object.freeze(['aiTaoTalisman', 'aiTaoPoison', 'aiTaoSummon', 'aiTaoHeal']) }),
    talisman: Object.freeze({ name: '符篆控场', range: 196, hpMul: 0.95, atkMul: 1.1, defMul: 0.92, speed: 146, kite: 0.72, skills: Object.freeze(['aiTalFire', 'aiTalPoison', 'aiTalSkeleton', 'aiTalRenew']) })
  });
  /** 十二名侠客的性格轮换，whale 固定猛攻。 */
  const AI_TRAIT_ASSIGN = Object.freeze(['aggressive', 'tactical', 'berserk', 'patient', 'tactical', 'aggressive', 'patient', 'berserk', 'aggressive', 'patient', 'tactical', 'berserk']);
  const PETS = Object.freeze([
    { id: 'star-foal', name: '星轨灵驹', color: '#65d9d0' },
    { id: 'ember-fox', name: '烬尾狐', color: '#d6b56d' },
    { id: 'jade-deer', name: '墨玉鹿', color: '#65d9a0' },
    { id: 'sky-wolf', name: '巡天狼', color: '#a7b5ae' }
  ]);
  const AI_DIALOGUES = Object.freeze({
    map: ['这条路通向仍亮着灯的街区。', '天穹枢今晚的扫描比平常安静。'],
    story: ['别只消灭故障，也听听它还在执行谁的命令。', '如果两条路都不对，就做出第三条。', '有人把你的答案也写好了，那就不叫回答。', '最优解是给别人用的，你只需要自己的那一句。'],
    housing: ['房子先给人住，再谈防线。', '锚点里有人等候，才值得回来。'],
    boss: ['世界 Boss 的核心隔离了终止协议，注意时间窗。', '伤害相同也会按先后排序，别拖到最后。'],
    equip: ['装备是工具，资格来自你怎样使用它。', '强化不会改变一件装备该守护谁。']
  });
  /** 钻石时装：购买即穿衣，真实改变角色外观并提供与价格匹配的属性。 */
  const FASHION_SLOTS = Object.freeze([
    { id: 'armor', name: '铠甲' }, { id: 'wings', name: '翅膀' }, { id: 'weapon', name: '武器' },
    { id: 'head', name: '头饰' }, { id: 'cloak', name: '披风' }
  ]);
  const FASHIONS = Object.freeze([
    {
      id: 'dark-armor', name: '黑暗神·铠甲', slot: 'armor', price: 30000, tier: 5, set: 'dark',
      color: '#14101c', accent: '#a855f7',
      desc: '玄铁浸过夜色，甲片间隙流动着不肯熄的暗焰。穿上它，你就是这座城最后的黑夜。',
      stats: { hp: 1800, atk: 260, def: 260, dmgRed: 12 }
    },
    {
      id: 'dark-wings', name: '黑天神之翼', slot: 'wings', price: 50000, tier: 5, set: 'dark',
      color: '#0d0a14', accent: '#7c3aed',
      desc: '一对从天穹裂隙裁下的黑翼，舒展时连光都不敢靠近。',
      stats: { hp: 1200, atk: 380, crit: 10, mspd: 30 }
    },
    {
      id: 'night-blade', name: '夜神裁决', slot: 'weapon', price: 40000, tier: 5, set: 'dark',
      color: '#0e0b14', accent: '#c084fc',
      desc: '刃身没有反光，因为它只负责在敌人意识到之前结束战斗。',
      stats: { atk: 520, crit: 15, critDmg: 45, hit: 8 }
    },
    {
      id: 'frost-crown', name: '霜穹王冠', slot: 'head', price: 18000, tier: 4, set: 'dark',
      color: '#b9e2ff', accent: '#7fd8ff',
      desc: '永冻回廊的霜花凝结成冠，戴着它的人不会被热浪动摇。',
      stats: { hp: 800, mp: 500, def: 110 }
    },
    {
      id: 'ember-cloak', name: '烬火披风', slot: 'cloak', price: 22000, tier: 4, set: 'dark',
      color: '#7a1f1f', accent: '#ff8a5c',
      desc: '用烬火王座的余烬织成，披风掠过之处，风都是烫的。',
      stats: { hp: 1000, dmgRed: 7, mspd: 14 }
    },
    // —— 星神 / 渊魔二周目时装：与主线主题同源，三件套有额外属性 ——
    {
      id: 'star-armor', name: '星神·凡人之铠', slot: 'armor', price: 36000, tier: 6, set: 'star',
      color: '#1d2a5e', accent: '#9fd4ff',
      desc: '星神说凡人脆弱，于是你把每一道裂痕都锻成拒绝神谕的证人。',
      stats: { hp: 2400, mp: 600, def: 320, dmgRed: 10 }
    },
    {
      id: 'star-wings', name: '星轨天翼', slot: 'wings', price: 54000, tier: 6, set: 'star',
      color: '#14204a', accent: '#b9e2ff',
      desc: '不是神赐的翅膀，是把星骸墓场的轨道缝在肩上的战旗。',
      stats: { hp: 1400, atk: 320, crit: 8, mspd: 40 }
    },
    {
      id: 'star-scepter', name: '星神反问', slot: 'weapon', price: 46000, tier: 6, set: 'star',
      color: '#dff3ff', accent: '#8ab4ff',
      desc: '权杖顶端不是宝石，而是一面小镜子：星神命令你跪下时，你照见了自己。',
      stats: { atk: 460, mp: 800, crit: 12, hit: 10 }
    },
    {
      id: 'star-crown', name: '破晓星冠', slot: 'head', price: 28000, tier: 6, set: 'star',
      color: '#e8f4ff', accent: '#ffe9a8',
      desc: '冠冕上没有王权，只有一行给人类留的座位号。',
      stats: { hp: 1200, mp: 700, def: 160, dodge: 6 }
    },
    {
      id: 'star-cloak', name: '流星未落', slot: 'cloak', price: 30000, tier: 6, set: 'star',
      color: '#4a63b8', accent: '#dff3ff',
      desc: '披风掠过夜空时，人们以为那是流星；其实是你赶去下一座城市的背影。',
      stats: { hp: 1600, dmgRed: 9, mspd: 20, mp: 300 }
    },
    {
      id: 'demon-armor', name: '渊魔·逆命铠', slot: 'armor', price: 38000, tier: 6, set: 'demon',
      color: '#390d1c', accent: '#ff3d6e',
      desc: '恶魔许诺力量，前提是交出名字。你留下名字，把力量从它手里抢了回来。',
      stats: { hp: 2800, atk: 420, def: 280, lifesteal: 6 }
    },
    {
      id: 'demon-wings', name: '恶魔之翼', slot: 'wings', price: 56000, tier: 6, set: 'demon',
      color: '#260610', accent: '#ff6b7a',
      desc: '翼膜是深渊的裂缝，飞过时能听见恶魔咬牙的声音。',
      stats: { hp: 1200, atk: 520, crit: 14, lifesteal: 5 }
    },
    {
      id: 'demon-scythe', name: '凡人终问', slot: 'weapon', price: 48000, tier: 6, set: 'demon',
      color: '#1b0710', accent: '#ff3d6e',
      desc: '镰刀本为收割灵魂，你却用它割断契约上写着“人类无权选择”的那一行。',
      stats: { atk: 680, crit: 18, critDmg: 55, lifesteal: 8 }
    },
    {
      id: 'demon-horns', name: '逆神角冠', slot: 'head', price: 32000, tier: 6, set: 'demon',
      color: '#4a0f1e', accent: '#ff8a5c',
      desc: '恶魔以角为荣，你把它戴成战书：我尚为人，绝不屈服。',
      stats: { hp: 1400, atk: 260, crit: 8, dmgRed: 6 }
    },
    {
      id: 'demon-cloak', name: '深渊不回声', slot: 'cloak', price: 34000, tier: 6, set: 'demon',
      color: '#6c1226', accent: '#ff3d6e',
      desc: '披风吞掉脚步声，却吞不掉你答应过孩子们要回来的那句话。',
      stats: { hp: 2000, dmgRed: 11, lifesteal: 4, mspd: 16 }
    },
    // —— 三周目·回声套：最亮的颜色，留给最不肯被安排的人 ——
    {
      id: 'echo-armor', name: '回声·未定铠', slot: 'armor', price: 46000, tier: 7, set: 'echo',
      color: '#2a2140', accent: '#c9a0ff',
      desc: '铠甲没有写好的守护对象，只在有人被安排时自己亮起。',
      stats: { hp: 3200, def: 240, dmgRed: 12, lifesteal: 3 }
    },
    {
      id: 'echo-wings', name: '回声·双生翼', slot: 'wings', price: 62000, tier: 7, set: 'echo',
      color: '#3b2b52', accent: '#ffe9a8',
      desc: '一边是零号算好的路，一边是你没走完的路，两只翅膀都在。',
      stats: { hp: 1800, atk: 420, mspd: 20, dodge: 8 }
    },
    {
      id: 'echo-weapon', name: '回声·未答之刃', slot: 'weapon', price: 52000, tier: 7, set: 'echo',
      color: '#4a3a63', accent: '#b9e2ff',
      desc: '刀锋上刻着所有被划掉的“可是”，挥出去时像很多人在同时说话。',
      stats: { atk: 620, crit: 14, critDmg: 44, hit: 8 }
    },
    {
      id: 'echo-head', name: '回声·为什么冠', slot: 'head', price: 36000, tier: 7, set: 'echo',
      color: '#2f2545', accent: '#c9a0ff',
      desc: '冠冕上没有一个正确答案，只有刻得歪歪扭扭的一句：为什么？',
      stats: { hp: 2000, mp: 900, def: 180, luck: 12 }
    },
    {
      id: 'echo-cloak', name: '回声·自己的答案', slot: 'cloak', price: 40000, tier: 7, set: 'echo',
      color: '#3a2b4a', accent: '#ffe9a8',
      desc: '披风里缝着一张空白纸。谁都不能替你写，包括过去的你。',
      stats: { hp: 2600, dmgRed: 13, lifesteal: 6, mspd: 18 }
    }
  ]);
  /** 三件套：同时穿戴同系列任意三件即生效，和主线「凡人仍可选择」主题呼应。 */
  const FASHION_SETS = Object.freeze({
    dark: { name: '黑夜裁决', need: 3, bonus: { hp: 1600, atk: 180, def: 120, dmgRed: 6 }, desc: '黑暗神三件齐穿：夜色替你挡下第一击。' },
    star: { name: '星神反问', need: 3, bonus: { hp: 2200, mp: 900, def: 180, crit: 8 }, desc: '星神三件齐穿：凡人的提问，让星光也停顿。' },
    demon: { name: '凡人终问', need: 3, bonus: { hp: 2400, atk: 320, lifesteal: 6, critDmg: 30 }, desc: '渊魔三件齐穿：契约被撕开，力量仍属于你。' },
    echo: { name: '众声的回答', need: 3, bonus: { hp: 3600, atk: 420, def: 260, crit: 10, dmgRed: 8 }, desc: '回声三件齐穿：每个“可是”都算数，哪怕它们彼此矛盾。' }
  });
  /**
   * 支线任务链：与主线、地图、战斗、活动、抽奖、时装与世界频道联动。
   * 阶段目标统一用 type + target 描述，事件由 liveops 事务层按真实行为推进。
   */
  const SIDE_QUESTS = Object.freeze([
    {
      id: 'sq-lantern', name: '守灯人', chapter: '第一支线 · 栖光街区', color: '#ffd166',
      intro: '药店老板说，栖光街的路灯每晚都亮着，却没人记得是谁在维护。他递给你一张泛黄的巡检表，上面只有前半页写了字。',
      stages: [
        { type: 'kill', target: 40, desc: '击杀 40 只普通怪', reward: { gold: 12000, stone: 3 }, text: '你把沿路的失控机兵清了一遍。巡检表第一行终于有了新的笔迹。' },
        { type: 'level', target: 30, desc: '角色达到 30 级', reward: { gold: 20000, gems: 30 }, text: '路灯的维护记录里，第一次出现了你的名字。' },
        { type: 'boss', target: 1, desc: '击败 1 名首领', reward: { gold: 30000, diamonds: 30 }, text: '首领倒下时，整条街的灯忽然一起亮了。' }
      ],
      outro: '药店老板把一盏旧灯交给你：“以后这段路，交给你了。”'
    },
    {
      id: 'sq-hangar', name: '未归队者', chapter: '第二支线 · 西侧机库', color: '#65d9d0',
      intro: '机库深处的广播还在播报归队命令。霍岚的录音说，只要还有人记得那些部件的名字，它们就不算被遗忘。',
      stages: [
        { type: 'activity', target: 3, desc: '完成 3 次月度活动挑战', reward: { gold: 18000, activity: 4 }, text: '你替机库跑完了三趟巡检，广播的杂音少了一点。' },
        { type: 'draw', target: 5, desc: '累计抽奖 5 次（盲盒或转盘）', reward: { gold: 15000, demonShard: 5 }, text: '第五次转盘停下时，机库里传来一声很轻的回应。' },
        { type: 'map', target: 1, desc: '解锁并前往任意轮回地图', reward: { gold: 26000, gems: 40 }, text: '轮回地图的信号接入机库，旧代号终于被改成了“巡界者”。' }
      ],
      outro: '广播最后播了一遍名单。这一次，每一个名字后面都跟着“已归队”。'
    },
    {
      id: 'sq-alley', name: '旧时代的答案', chapter: '第三支线 · 西南暗巷', color: '#e8e5d8',
      intro: '闻九把柜台上的枪擦了擦：“大人，时代变了。可不管哪一代，枪口都该知道避开谁。”',
      stages: [
        { type: 'buyGun', target: 1, desc: '从暗巷枪商购入燧星铳', reward: { gold: 36000, diamonds: 60 }, text: '枪到手的那一刻，暗巷尽头有人在笑。' },
        { type: 'gunKill', target: 30, desc: '用燧星铳击杀 30 个目标', reward: { gold: 24000, gems: 50 }, text: '三十次扣扳机，你一次也没有把枪口对准居民。' },
        { type: 'enhance', target: 5, desc: '完成 5 次装备强化', reward: { gold: 30000, stone: 8 }, text: '闻九看了眼强化后的枪，点了点头：“这件工具，配得上它的答案。”' }
      ],
      outro: '暗巷的灯牌亮了五个字：时代变了。下面一行小字写着——但人没变。'
    },
    {
      id: 'sq-neon', name: '霓虹下的约定', chapter: '第四支线 · 天穹夜城', color: '#b978ff',
      intro: '世界频道有人说，天穹枢的霓虹会在某个时刻同时闪三下，那是城市在跟守夜人打招呼。',
      stages: [
        { type: 'chat', target: 3, desc: '在世界频道发言 3 次', reward: { gold: 15000, voucherCents: 100 }, text: '你说了三句话。频道里有人回：“欢迎回来，守夜的。”' },
        { type: 'fashion', target: 2, desc: '拥有 2 件钻石时装', reward: { gold: 20000, diamonds: 80 }, text: '衣橱里的两件衣服挂在一起，霓虹照出两种颜色。' },
        { type: 'drawTen', target: 1, desc: '完成一次十连抽', reward: { gold: 40000, diamonds: 100 }, text: '十连的最后一格停下时，天穹枢的霓虹正好闪了三下。' }
      ],
      outro: '城市没有说话，但每条街的灯都替它回答了：下次再见，守夜人。'
    }
  ]);
  /** 彩蛋图鉴：只有触发后才显示完整故事，未解锁时给出可探索的提示。 */
  const EASTER_EGGS = Object.freeze([
    { id: 'egg-era', name: '大人，时代变了', hint: '旧时代的答案，藏在西南暗巷的柜台后。', trigger: 'buyGun', reward: { gold: 36000, diamonds: 60 }, text: '闻九把枪推过来：“时代变了。可枪口该避开谁，这句话没变。”' },
    { id: 'egg-ten', name: '十连不是终点', hint: '一次抽十次，看看最后一格。', trigger: 'drawTen', reward: { gold: 12000, diamonds: 30 }, text: '十格结果同时翻开。你忽然明白，抽奖最有趣的是有人陪你一起看。' },
    { id: 'egg-forge', name: '铸片收藏家', hint: '把散落的魔神铸片攒到 80 片。', trigger: 'demonShard80', reward: { gems: 100, gold: 10000 }, text: '八十片铸片在掌心排成一列，像一支终于归队的队伍。' },
    { id: 'egg-night', name: '霓虹不眠', hint: '深夜登录，城市还醒着。', trigger: 'nightLogin', reward: { gold: 8888, diamonds: 20 }, text: '凌晨的城市比白天安静，但灯一盏也没灭。它们在等你回来。' },
    { id: 'egg-whale', name: '首富的问候', hint: '击败那位总在榜首的本地侠客。', trigger: 'whaleDefeat', reward: { diamonds: 200, gold: 20000 }, text: '天穹首富倒下时笑了：“钱买不到这个。你赢了，我认。”' },
    { id: 'egg-wardrobe', name: '衣橱里的旧照片', hint: '同时在五个部位穿上任意三件钻石时装（卸下再穿也会触发）。', trigger: 'fashion3', reward: { gems: 200, gold: 15000 }, text: '三件衣服挂在同一个衣橱里，像三个人终于坐到了一张桌上。' },
    { id: 'egg-reborn', name: '轮回的回声', hint: '完成第十次转生。', trigger: 'reborn10', reward: { diamonds: 1000, gold: 100000 }, text: '第十枚印记合拢时，你听见城市说：大家都回来了。' },
    { id: 'egg-voice', name: '世界频道的第一句话', hint: '在世界频道开口说话。', trigger: 'chat', reward: { gold: 5000, voucherCents: 50 }, text: '你的名字第一次出现在世界频道。有人回了一个字：在。' },
    { id: 'egg-vault', name: '聚宝盆的第四格', hint: '一天之内把免费金币领满。', trigger: 'vaultFull', reward: { gold: 20000, diamonds: 30 }, text: '聚宝盆的第四格弹开，里面不是金币，是一张写着“辛苦了”的纸条。' },
    { id: 'egg-rival', name: '不打不相识', hint: '击败 3 名找上门来的敌对侠客。', trigger: 'rival3', reward: { gold: 18000, gems: 60 }, text: '第三个对手躺下时说：“下次别掉装备了，我跟你聊聊天就行。”' },
    { id: 'egg-echo', name: '清单边角的字', hint: '完成三周目第 19 章，读回那份被安排好的人生清单。', trigger: 'echoList', reward: { gold: 30000, diamonds: 120 }, text: '清单最后一页的空白处，有人用铅笔写了两个字：可是。' },
    { id: 'egg-maybe', name: '所有人的“可是”', hint: '完成三周目第 21 章，为被删掉的回答留下一面墙。', trigger: 'maybeWall', reward: { gems: 200, diamonds: 200 }, text: '墙很满，谁也说服不了谁。可它比任何最优解都热闹。' }
  ]);
  /** 世界频道自发台词：AI 会按节奏主动发言，不需要玩家点击对话。 */
  const WORLD_LINES = Object.freeze([
    '刚从深渊回来，那边的怪比昨天凶多了，组队吗？',
    '有人在世界 Boss 里抢到第一了吗？那张代金券真香。',
    '轮回十图越往后越好看，烬火王座的光晃得我睁不开眼。',
    '新手七日狂欢的盲盒记得抽，我上次开出星轨灵驹了。',
    '魔神转盘没抽中别灰心，至少还能拿铸片换部件。',
    '这城市的霓虹灯一直亮着，像是在等谁回来。',
    '转生别急着冲，先把转生丹和金币备齐。',
    '刚才被一个AI侠客单挑了，掉了一件装备，心疼。',
    '主线剧情读到第四章，那段对话我看了两遍。',
    '挂机记得选最高转的地图，经验差很多。',
    '谁在收灵食？我包包里堆了一堆。',
    '天穹枢昨晚又刷新了，街角那个卖枪的商人还在吗？',
    '别小看减伤词条，高转地图没它站不住。',
    '今天的世界 Boss 准点刷新，别错过伤害排名。',
    '我在这区服练了个新号，从头体验一遍还是挺有意思。',
    '今天收到一份“人生清单”，连我几点睡觉都安排好了，我偏不。',
    '零号中枢那边静得吓人，连怪都不喊口号，只说“已优化”。',
    '你们谁也别替我选，我自己选错了自己认。'
  ]);
  /** AI 对玩家发言的自然回应。 */
  const AI_REPLIES = Object.freeze([
    '收到，我也正往那边走。',
    '这句我记下了，一会儿世界频道见。',
    '哈哈，说得好。我这趟也快打到头了。',
    '别急，我刚在那边清完一轮，怪很好打。',
    '同感，这地图的节奏确实比以前顺。',
    '要搭个伴吗？我战力应该跟得上。',
    '我先去探路，有情况世界频道喊你。',
    '我的那份清单也写好了，我没签。',
    '说得好，谁也别替谁活。'
  ]);
  return Object.freeze({
    SAVE_KEY, LEGACY_KEY, SERVER_NAMES, CURRENCIES, RECHARGES, PACKS, PRODUCTS,
    ACTIVITIES, MONTH_TASKS, MERCHANT_EXCHANGES, ARTIFACTS, ARTIFACT_SET_BONUS,
    RELIC_STORIES, PROLOGUE, STORY_CHAPTERS, STORY_KILL_LABELS, ASCENSION_RANKS, REBORN_TASKS, REBORN_STORY, HOMES, HOME_DECOR, CITY_BUILDINGS,
    AI_NAMES, AI_CLASS_ASSIGN, AI_TRAITS, AI_COMBAT_STYLE, AI_TRAIT_ASSIGN,
    PETS, AI_DIALOGUES, WORLD_LINES, AI_REPLIES, FASHIONS, FASHION_SLOTS, FASHION_SETS,
    SIDE_QUESTS, EASTER_EGGS, GEMS_SHRINE
  });
}));
