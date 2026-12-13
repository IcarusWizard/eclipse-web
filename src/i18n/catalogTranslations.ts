import { AppLanguage } from './LanguageContext';

const SHIP_TYPE_ZH: Record<string, string> = {
  interceptor: '拦截机',
  cruiser: '巡洋舰',
  dreadnought: '无畏舰',
  starbase: '星际基地',
  orbital: '轨道站',
  ancient: '远古舰',
  guardian: '守护者',
  gcds: '银河中心防御系统',
};

const RESOURCE_ZH: Record<string, string> = {
  money: '信用点',
  science: '科研',
  material: '材料',
  materials: '材料',
  any: '任意资源',
};

const PHASE_ZH: Record<string, string> = {
  action: '行动阶段',
  ACTION: '行动阶段',
  ACTION_PHASE: '行动阶段',
  combat: '战斗阶段',
  COMBAT: '战斗阶段',
  COMBAT_PHASE: '战斗阶段',
  upkeep: '维护阶段',
  UPKEEP: '维护阶段',
  UPKEEP_PHASE: '维护阶段',
  cleanup: '清理阶段',
  CLEANUP: '清理阶段',
  CLEANUP_PHASE: '清理阶段',
  game_over: '游戏结束',
  GAME_OVER: '游戏结束',
  FINISHED: '游戏结束',
  setup: '初始设置',
};

const TECH_CATEGORY_ZH: Record<string, string> = {
  nano: '纳米科技',
  grid: '网格科技',
  military: '军事科技',
  rare: '稀有科技',
};

const TECH_ZH: Record<string, { name: string; description: string }> = {
  nanorobots: {
    name: '纳米机器人',
    description: '每次【建造】行动可至多建造 3 项（基础为 2 项）。',
  },
  fusion_drive: {
    name: '聚变引擎',
    description: '解锁舰船配件：聚变引擎（航速 2，先攻 +2，耗能 2）。',
  },
  orbital: {
    name: '轨道站',
    description: '允许在受控星区建造轨道站（提供 1 个信用点/科研殖民位以扩展人口容量）。',
  },
  advanced_robotics: {
    name: '高级机械学',
    description: '立即从储备区拿取 1 枚额外影响力圆片放到影响力轨上。',
  },
  advanced_labs: {
    name: '高级实验室',
    description: '允许在带有星标的进阶科研行星上殖民。',
  },
  monolith: {
    name: '巨石碑',
    description: '允许建造巨石碑建筑（花费 10 材料，游戏结束提供 3 VP）。',
  },
  wormhole_generator: {
    name: '虫洞发生器',
    description: '允许舰船在只需单侧虫洞相连的相邻星区之间移动或扩张影响力。',
  },
  artifact_key: {
    name: '遗物密钥',
    description: '每控制 1 颗带遗物标记的行星，立即从仓库获得 5 项任选资源。',
  },
  gauss_shield: {
    name: '高斯护盾',
    description: '解锁舰船配件：高斯护盾（使敌方命中检定 -1，无耗能）。',
  },
  fusion_source: {
    name: '聚变反应堆',
    description: '解锁舰船配件：聚变反应堆（提供 +6 能量）。',
  },
  improved_hull: {
    name: '强化船体',
    description: '解锁舰船配件：强化船体（+2 装甲值）。',
  },
  positron_computer: {
    name: '正电子计算机',
    description: '解锁舰船配件：正电子计算机（命中 +2，先攻 +1，耗能 1）。',
  },
  advanced_economy: {
    name: '高级经济学',
    description: '允许在带有星标的进阶信用点行星上殖民。',
  },
  tachyon_drive: {
    name: '超光速引擎',
    description: '解锁舰船配件：超光速引擎（航速 3，先攻 +3，耗能 3）。',
  },
  antimatter_cannon: {
    name: '反物质加农炮',
    description: '解锁舰船配件：反物质加农炮（1 颗红骰，每命中 4 伤害，耗能 4）。',
  },
  quantum_grid: {
    name: '量子网格',
    description: '立即获得 2 枚额外影响力圆片放到影响力轨上。',
  },
  neutron_bombs: {
    name: '中子炸弹',
    description: '对无防御敌方行星轰炸时无需掷骰即可摧毁全部人口方块。',
  },
  starbase: {
    name: '星际基地',
    description: '允许在建造阶段在自己控制的星区建造星际基地（最高先攻 +4，+2 装甲）。',
  },
  plasma_cannon: {
    name: '等离子加农炮',
    description: '解锁舰船配件：等离子加农炮（1 颗橙骰，每命中 2 伤害，耗能 2）。',
  },
  phase_shield: {
    name: '相位护盾',
    description: '解锁舰船配件：相位护盾（使敌方命中检定 -2，耗能 1）。',
  },
  advanced_mining: {
    name: '高级采矿术',
    description: '允许在带有星标的进阶材料行星上殖民。',
  },
  tachyon_source: {
    name: '超光速能源',
    description: '解锁舰船配件：超光速能源（提供 +9 能量）。',
  },
  gluon_computer: {
    name: '胶子计算机',
    description: '解锁舰船配件：胶子计算机（命中 +3，先攻 +2，耗能 2）。',
  },
  plasma_missile: {
    name: '等离子导弹',
    description: '解锁舰船配件：等离子导弹（开火前发射 2 颗橙骰导弹，耗能 1）。',
  },
  antimatter_splitter: {
    name: '反物质分裂器',
    description: '加农炮造成的单颗红/多点伤害骰可自由拆分分配给多个合法目标。',
  },
  neutron_absorber: {
    name: '中子吸收器',
    description: '使敌方【中子炸弹】对己方行星轰炸时必须正常掷骰生效。',
  },
  conifold_field: {
    name: '锥形力场',
    description: '解锁舰船配件：锥形力场（+3 装甲值，耗能 2）。',
  },
  absorption_shield: {
    name: '吸收护盾',
    description: '解锁舰船配件：吸收护盾（敌方命中 -1 且提供 +4 能量）。',
  },
  cloaking_device: {
    name: '隐形装置',
    description: '允许舰船压制或绕过含少量敌舰的非阻塞星区。',
  },
  improved_logistics: {
    name: '高效后勤',
    description: '每次【移动】行动可进行 +1 次额外舰船移动激活。',
  },
  sentient_hull: {
    name: '智能船体',
    description: '解锁舰船配件：智能船体（+1 装甲，命中 +1）。',
  },
  soliton_cannon: {
    name: '孤子加农炮',
    description: '解锁舰船配件：孤子加农炮（1 颗蓝骰，每命中 3 伤害，耗能 3）。',
  },
  transition_drive: {
    name: '跃迁引擎',
    description: '解锁舰船配件：跃迁引擎（航速 3，无耗能）。',
  },
  warp_portal: {
    name: '曲速传送门',
    description: '立即在自己控制的一个星区放置曲速传送门，使所有传送门星区互相视为相邻。',
  },
  flux_missile: {
    name: '通量导弹',
    description: '解锁舰船配件：通量导弹（2 颗黄骰导弹，先攻 +1，无耗能）。',
  },
  pico_modulator: {
    name: '皮米调节器',
    description: '每次【升级】行动可额外安装 +2 个舰船配件。',
  },
  ancient_labs: {
    name: '远古实验室',
    description: '立即免费抽取并检视探索发现板块。',
  },
  zero_point_source: {
    name: '零点能源核心',
    description: '解锁舰船配件：零点能源核心（提供 +12 能量）。',
  },
  metasynthesis: {
    name: '超合成技术',
    description: '可殖民任意类型的进阶行星（信用点、科研、材料皆可）。',
  },
  rift_cannon: {
    name: '裂隙加农炮',
    description: '解锁舰船配件：裂隙加农炮（1 颗紫骰，无视护盾与计算机，可能造成自伤）。',
  },
};

const PART_ZH: Record<string, string> = {
  nuclear_source: '核能核心',
  fusion_source: '聚变反应堆',
  tachyon_source: '超光速能源',
  zero_point_source: '零点能源核心',
  hypergrid_source: '超网格能源',
  muon_source: 'μ子能源 (槽外)',
  nuclear_drive: '核能引擎',
  fusion_drive: '聚变引擎',
  tachyon_drive: '超光速引擎',
  conformal_drive: '保形引擎',
  nonlinear_drive: '非线性引擎',
  transition_drive: '跃迁引擎',
  jump_drive: '跳跃引擎',
  electron_computer: '电子计算机',
  positron_computer: '正电子计算机',
  gluon_computer: '胶子计算机',
  axion_computer: '轴子计算机',
  gauss_shield: '高斯护盾',
  phase_shield: '相位护盾',
  flux_shield: '通量护盾',
  inversion_shield: '反演护盾',
  absorption_shield: '吸收护盾',
  morph_shield: '变形护盾',
  regenerative_hull: '再生装甲',
  hull: '基础船体',
  improved_hull: '强化船体',
  conifold_field: '锥形力场',
  shard_hull: '碎片船体',
  sentient_hull: '智能船体',
  ion_cannon: '离子加农炮',
  plasma_cannon: '等离子加农炮',
  soliton_cannon: '孤子加农炮',
  antimatter_cannon: '反物质加农炮',
  rift_cannon: '裂隙加农炮',
  rift_conductor: '裂隙传导器',
  ion_disruptor: '离子干扰炮',
  ion_turret: '离子炮塔',
  plasma_turret: '等离子炮塔',
  soliton_charger: '孤子充能炮',
  ion_missile: '离子导弹',
  plasma_missile: '等离子导弹',
  flux_missile: '通量导弹',
  soliton_missile: '孤子导弹',
  antimatter_missile: '反物质导弹',
  shift_port: '转换接口',
};

const FACTION_ZH: Record<string, { name: string; trait?: string }> = {
  terran_federation: { name: '地球联邦 (人族)', trait: '均衡起始经济、探索与 2:1 贸易比率。' },
  terran_directorate: { name: '地球督导部 (人族)', trait: '先进军事后勤与标准化舰队学说。' },
  terran_republic: { name: '地球共和国 (人族)', trait: '民主科学倡议与快速科技扩张。' },
  terran_conglomerate: { name: '地球财团 (人族)', trait: '工业巨头，拥有充裕的起始商业流动性。' },
  terran_union: { name: '地球联盟 (人族)', trait: '专精超空间航道测绘的联合学术理事会。' },
  terran_alliance: { name: '地球同盟 (人族)', trait: '拥有稳固殖民网络的协作防御公约组织。' },
  eridani_empire: { name: '埃里达尼帝国', trait: '起始 26 信用点、2 个随机发现板块，少 2 枚影响力圆片。' },
  hydran_progress: { name: '海德拉学者', trait: '极强科研能力（研究行动 2 次，起始进阶科研星）。' },
  planta: { name: '植物种族', trait: '每探索行动可翻 2 个星区，星区终局额外 +1 VP，但船只脆弱。' },
  descendants_of_draco: { name: '德拉科后裔', trait: '与远古舰和平共处，无法攻打远古舰，但每个未摧毁远古舰星区终局 +1 VP。' },
  mechanema: { name: '机械种族', trait: '造价低廉，每次升级/建造效率更高。' },
  orion_hegemony: { name: '猎户座霸权', trait: '起始即拥有巡洋舰与高斯护盾，全部战舰自带额外能量与先攻加成。' },
  wardens_of_magellan: { name: '麦哲伦守望者', trait: '遗迹猎手：16 枚圆片，起始聚变能源，游戏结束每件远古配件 +1 VP。' },
  enlightened_of_lyra: { name: '天琴座悟道者', trait: '起始带神社建筑，探索或外交后可建神社获取大量终局 VP。' },
  the_exiles: { name: '流亡者', trait: '不可建造星际基地，以带武装的强化轨道站替代星际基地防卫领地。' },
  rho_indi_syndicate: { name: '罗印第辛迪加', trait: '不可建造无畏舰，自带闪避护盾，大使位更少但机动灵活。' },
  atlantians: {
    name: '亚特兰蒂斯人 (Atlantians)',
    trait: '起始拥有远古实验室科技，获取探索发现板块时双抽选一（排除+6材料与远古巡洋舰），研发后可免费升级 1 个该科技解锁配件；舰船上每件发现配件终局 +1 VP，且同船型第 2 件起建造多耗 +1 材料。',
  },
  mega_war_inc: {
    name: '巨战公司 (Mega War Inc.)',
    trait: '人类起源商业军工巨头：3 材料/3 科研/2 金钱开局；模块化联动蓝图（每次升级 1 格同步影响联动船型）；建造时可用 3 材料将任意星区（含敌方/牵制星区）的拦截舰升巡洋舰或巡洋舰升无畏舰；定制军事与 6 格纳米科技轨；禁用方尖碑且不可立即装配发现配件。',
  },
  remnants_of_ra: {
    name: '拉之余晖 (Remnants of Ra)',
    trait: '先祖力场（Power of the Ancients）：在所有带遗物钥匙（Artifact）的受控星区（含母星 255 号奥西里斯赛特）额外获得 1 个可放置任意种类人口方块的万能槽位；先祖秘辛（Secrets of the Ancients）：终局每个受控遗物星区额外 +1 VP。开局自带等离子加农炮与标准蓝图，4:1 贸易，影响力每次仅翻正 1 艘殖民船。',
  },
  the_horde: {
    name: '战吼部落 (The Horde)',
    trait: '生而好战：骰出自然 6 命中时额外 +1 伤害（裂缝武器除外），拦截舰/巡洋舰/星际基地先攻各 -1；突袭掠夺：移动行动额外附带 1 次建造激活；全军备战：在未控制星区损失拦截舰/巡洋舰/无畏舰时分别获得 1/2/3 材料；专注备战：每次升级 3 次必须分配给不同船型，替代科技轨每行仅 4 格（0/-1/-3/-5，满行 1 VP）。自带中子炸弹与纳米机器人、4 艘殖民船、5 声望轨（仅 2 格兼放大使）。',
  },
  children_of_light: {
    name: '光明之子 (Children of Light)',
    trait: '神圣共融：可自由进入远古星区，每回合结束按在场非远古本族舰数放置祈祷标记，达远古舰 2 倍可立即占领；神圣远征：转化远古舰为己用（独立 5 槽 3⚡ 蓝图，无巡洋舰），升级赠送 1 次免费远古改装，终局每艘受控远古舰 +1 VP；神圣启迪：有远古舰参战的战斗开始时，其余己方舰船可选 +1 命中或 -1 护盾。',
  },
  techno_mages: {
    name: '科技法师 (Techno-Mages)',
    trait: '科技总有出路：即使未研发高阶科技，也可消耗 2 艘殖民船在高级行星殖民；科技魔法：每场战斗开始前，可为每型参战战舰蓝图的任一槽位临时升级 1 件非远古已解锁配件（遵守能量限制，不可移除配件，战后含行星轰炸立即恢复）；受限制造：建造行动仅 1 次激活，影响力行动仅翻正 1 艘殖民船；无初始科技，开局前可花费起始科研购买 1 项科技。',
  },
  vorlons: {
    name: '沃隆人 (Vorlons)',
    trait: '科技大师：所有科研减免额外 +1（纳米轨为 6 槽 -2..-9）；可支付递增的不可减免科研附加费（首次 +2，之后 +3/+4…）将科技放入任意非对应科技轨。有机科技：每研发 1 项新科技，可免费执行 1 次仅限该科技的升级（UPG 1）。再生装甲：所有战舰起始自带再生装甲（+1 船体，每轮战斗结束回复 1 损伤；对远古舰无效，但对守护者与 GCDS 有效）。终局沃隆或其盟友控制银河中心（#1）+2 VP；4:1 贸易，3 金钱/3 科研/2 材料开局于 235 号星区沃拉。',
  },
  the_sentinels: {
    name: '哨兵族 (The Sentinels)',
    trait: '机动修道院：星际基地固有 1 移动力，但只能在己方控制星区之间移动；所有响应行动（跳过后的移动/建造/升级）额外获得 1 次仅限星际基地的激活。命运眷顾：太空战斗每轮可免费重掷 1 颗伤害骰（导弹轮 1 次、每个交战轮 1 次）。初始自带星际基地科技与 1 座星际基地（替代拦截舰），3/3/3 资源、3 艘殖民船、3:1 贸易与 5 格声望轨（首格仅声望，4 格兼放大使），开局于 219 号星区加勒登。',
  },
  the_spiral: {
    name: '螺旋一族 (The Spiral)',
    trait: '心智：仅 1 条 7 格综合科技轨（0..-8，可置入任意色科技），开局从科技盘免费拿取 1 枚印刷费用最低的科技。躯体：每型战舰配 1 枚转换接口，开战前可切换离子炮/电子电脑/船体（第 5 项科技后升级为第 2 阶段配件），战后立即结算轰炸。科研 2:1 贸易（其余 3:1）。',
  },
  legion_of_midas: {
    name: '迈达斯军团 (Legion of Midas)',
    trait: '点金手：执行行动前可花费信用点获得 +1 次同类型激活（探索4/研发3/升级1/建造1/移动1/影响力额外圆片1；剩余 ≤7 枚圆片时费用 +1）。金钱即力量：277 号母星高级金钱格开局预置 1 枚人口方块。闪耀代价：首位跳过仅得 1 信用点。',
  },
  heralds_of_ragnarok: {
    name: '诸神黄昏先驱 (Heralds of Ragnarök)',
    trait: '突袭（移动附带 +1 建造激活）与重整（建造附带 +1 移动激活）。特制舰船：拦截舰 4 材料（5 槽含额外船体，先攻 1）、巡洋舰 4 材料（5 槽无基础船体，先攻 2）。开局于 299 号世界树星区配置 1 艘巡洋舰（替代拦截舰）。',
  },
  jotunn: {
    name: '约顿巨人 (Jotunn)',
    trait: '无畏雄心：常规建造/升级/移动获得 1 次常规激活与 1 次特殊激活（可用于 +1 同类激活或对无畏舰执行建造/升级/移动）。人口稀少：影响力行动仅翻回 1 艘殖民船。额外得分：终局每艘无畏舰 +1 VP。开局自带高阶采矿，并在 241 号方舟星区高阶材料格预置 1 枚方块。',
  },
  kurita_prefecture: {
    name: '栗田幕府 (Kurita Prefecture)',
    trait: '礼让先手：第 1 轮战斗对手先结算导弹与第 1 轮常规交战，第 2 轮起恢复常规先攻。胜荣败辱、死战不退：胜战声望 +1 VP（伤害方块标记）、败战 -1 VP；撤退则不抽声望；背叛者 -4 VP。精锐武士：全舰面板外命中 +1，星际基地 +1 船体；于江户 (#251) 自带相位护盾开局。',
  },
};

const EXPANSION_ZH: Record<string, { name: string; shortName: string; description: string }> = {
  rift_cannon: {
    name: '裂隙加农炮',
    shortName: '裂隙炮',
    description: '引入高波动紫色裂隙骰、「裂隙加农炮」稀有科技及「裂隙传导器」发现板块。',
  },
  remnants_of_worlds_afar: {
    name: '遥远世界的遗迹 (Remnants)',
    shortName: '遗迹扩展',
    description: '新增 6 枚探索发现板块（跳跃引擎、变形护盾、遗物法典、远古之力、2 枚 +3 金钱+3 资源）与 3 种遗迹中立舰船蓝图。',
  },
  turn_order: {
    name: '行动顺位变体',
    shortName: '顺位变体',
    description: '每轮玩家行动顺位不再固定顺时针，而是依上一轮各玩家“跳过”的先后顺序重新排列。',
  },
  seekers: {
    name: '探索者扩展 (Seekers)',
    shortName: '探索者',
    description: '加入两个机制独特的外星文明：麦哲伦守望者与天琴座启蒙者。',
  },
  outcasts: {
    name: '放逐者扩展 (Outcasts)',
    shortName: '放逐者',
    description: '加入两个来自银河边缘的外星文明：流亡者与罗印第辛迪加。',
  },
  minor_species: {
    name: '次要种族大使',
    shortName: '次要种族',
    description: '引入 9 枚次要种族大使板块，行动阶段随时可花费信用点与之结盟获取永久加成与终局分数。',
  },
  warped_universe: {
    name: '曲率宇宙图板',
    shortName: '曲率宇宙',
    description: '适用于 2–5 人的紧凑平衡图板，通过大型曲率扇区与环级虫洞通道连通星域。',
  },
  galactic_events: {
    name: '银河事件',
    shortName: '银河事件',
    description: '加入 8 枚特殊天体星区板块，包含星云、脉冲星、超新星与黑洞。',
  },
  community_balance: {
    name: '社区平衡补丁',
    shortName: '平衡补丁',
    description: '社区验证的舰船配件数值与战斗声望板块抽取平衡性调整。',
  },
  community_factions: {
    name: '社区扩展种族 (Community Factions)',
    shortName: '社区种族',
    description: '引入社区精选外星种族，如亚特兰蒂斯人、巨战公司、拉之余晖、战吼部落等。',
  },
};

const MINOR_SPECIES_ZH: Record<string, { name: string; vpDescription: string; abilityDescription: string }> = {
  minor_species_reputation_vp: {
    name: '声望公会',
    vpDescription: '终局时声望轨每有 1 枚声望板块得 1 VP',
    abilityDescription: '游戏结束时，你声望轨上每有 1 枚声望板块便获得 1 点胜利分。',
  },
  minor_species_ambassador_vp: {
    name: '外交飞地',
    vpDescription: '终局时每有 1 枚大使板块（含自身）得 1 VP',
    abilityDescription: '游戏结束时，每枚大使板块（含本板块自身）记 1 点胜利分。',
  },
  minor_species_flat_vp: {
    name: '远古显贵',
    vpDescription: '终局固定得 3 VP',
    abilityDescription: '游戏结束时直接获得 3 点胜利分。',
  },
  minor_species_population_cube: {
    name: '殖民先驱',
    vpDescription: '终局得 1 VP',
    abilityDescription: '立即从任一资源人口轨拿取 1 枚人口方块放置于此板块（提前释放产出）。终局记 1 VP。',
  },
  minor_species_cruiser_discount: {
    name: '巡洋舰工坊',
    vpDescription: '终局得 1 VP',
    abilityDescription: '建造巡洋舰时费用 -1 材料。终局记 1 VP。',
  },
  minor_species_dreadnought_discount: {
    name: '无畏舰工程师',
    vpDescription: '终局得 1 VP',
    abilityDescription: '建造无畏舰时费用 -2 材料。终局记 1 VP。',
  },
  minor_species_orbital_discount: {
    name: '轨道建筑师',
    vpDescription: '终局得 1 VP',
    abilityDescription: '建造轨道站时费用 -1 材料。终局记 1 VP。',
  },
  minor_species_monolith_discount: {
    name: '巨石匠师',
    vpDescription: '终局得 1 VP',
    abilityDescription: '建造纪念碑时费用 -2 材料。终局记 1 VP。',
  },
  minor_species_tech_discount: {
    name: '科研联合体',
    vpDescription: '终局得 1 VP',
    abilityDescription: '研发科技时费用 -1 科研（仍需满足科技最低科研费用）。终局记 1 VP。',
  },
};

const DISCOVERY_ZH_BY_NAME: Record<string, { name: string; description: string }> = {
  '+6 Materials': {
    name: '+6 材料',
    description: '立即获得 6 点材料，或保留此板块（终局计 2 VP）。',
  },
  '+5 Science': {
    name: '+5 科研',
    description: '立即获得 5 点科研，或保留此板块（终局计 2 VP）。',
  },
  '+8 Money': {
    name: '+8 信用点',
    description: '立即获得 8 点信用点，或保留此板块（终局计 2 VP）。',
  },
  '+2 Materials, +2 Science, +3 Money': {
    name: '+2 材料, +2 科研, +3 信用点',
    description: '立即获得 2 材料、2 科研和 3 信用点，或保留此板块（终局计 2 VP）。',
  },
  '+3 Money +3 Resource': {
    name: '+3 信用点 +3 任选资源',
    description: '立即获得 3 点信用点及自选 3 点额外资源（3 材料、3 科研或 3 信用点），或保留此板块（终局计 2 VP）。',
  },
  'Ancient Tech': {
    name: '远古科技',
    description: '免费拿取科技供应盘中印刷费用最低的常规科技板块，或保留此板块（终局计 2 VP）。',
  },
  'Ancient Cruiser': {
    name: '远古巡洋舰',
    description: '立即在该星区免费部署 1 艘未建造的巡洋舰，或保留此板块（终局计 2 VP）。',
  },
  'Ancient Orbital': {
    name: '远古轨道站',
    description: '立即在该星区建造 1 座轨道站并获得 2 材料，或保留此板块（终局计 2 VP）。',
  },
  'Ancient Monolith': {
    name: '远古纪念碑',
    description: '立即在该星区建造 1 座纪念碑（终局计 3 VP），或保留此板块（终局计 2 VP）。',
  },
  'Ancient Warp Portal': {
    name: '远古折跃门',
    description: '在该星区放置折跃门（连通所有折跃门星区，终局若控制得 2 VP），或保留此板块（终局计 2 VP）。',
  },
  'Ion Disruptor': {
    name: '离子干扰炮',
    description: '远古武器配件：1 颗黄骰（1 伤），先攻 +3，耗能 0。',
  },
  'Ion Turret': {
    name: '离子炮塔',
    description: '远古武器配件：2 颗黄骰（每命中 1 伤），耗能 0。',
  },
  'Plasma Turret': {
    name: '等离子炮塔',
    description: '远古武器配件：2 颗橙骰（每命中 2 伤），耗能 3。',
  },
  'Soliton Charger': {
    name: '孤子充能炮',
    description: '远古重型武器：1 颗蓝骰（3 伤），耗能 1，先攻 0。',
  },
  'Ion Missile': {
    name: '离子导弹',
    description: '远古导弹配件：3 枚黄色导弹（每枚 1 伤），先攻 0，耗能 0。',
  },
  'Axion Computer': {
    name: '轴子计算机',
    description: '远古瞄准计算机：命中 +2，先攻 +1，耗能 0。',
  },
  'Antimatter Missile': {
    name: '反物质导弹',
    description: '远古导弹配件：1 枚红色导弹（4 伤），耗能 0。',
  },
  'Muon Source': {
    name: 'μ子反应堆',
    description: '远古能源配件：提供 +2 能量，先攻 +1（置入蓝图外侧，不占格位）。',
  },
  'Flux Shield': {
    name: '通量护盾',
    description: '远古护盾配件：护盾 -3（敌方命中难度 +3），先攻 +1，耗能 2。',
  },
  'Conformal Drive': {
    name: '保形引擎',
    description: '远古推进引擎：航速 4，先攻 +2，耗能 2。',
  },
  'Nonlinear Drive': {
    name: '非线性引擎',
    description: '远古推进引擎：航速 2，提供 +2 能量。',
  },
  'Shard Hull': {
    name: '碎片船体',
    description: '远古晶体船体：+3 装甲值（船体耐久）。',
  },
  'Hypergrid Source': {
    name: '超网格反应堆',
    description: '远古能源配件：提供 +11 能量，耗能 0。',
  },
  'Inversion Shield': {
    name: '反演护盾',
    description: '远古护盾配件：护盾 -2（敌方命中难度 +2），提供 +2 能量。',
  },
  'Soliton Missile': {
    name: '孤子导弹',
    description: '远古导弹配件：1 枚蓝色导弹（3 伤），先攻 +1，耗能 0。',
  },
  'Rift Conductor': {
    name: '裂隙传导器',
    description: '远古特殊配件：1 颗紫色裂隙骰，+1 船体，耗能 1。',
  },
  'Jump Drive': {
    name: '跳跃引擎',
    description: '远古引擎：每次移动激活期间，装备跳跃引擎的舰船可无视虫洞连接跳至任意相邻星区（跨越无虫洞边与封锁线）。耗能 2。',
  },
  'Morph Shield': {
    name: '变形护盾',
    description: '远古护盾：护盾 -1（敌方命中难度 +1）；每轮常规交战后移除 1 枚伤害方块。耗能 0。',
  },
  'Artifact Codex': {
    name: '遗物法典',
    description: '特殊发现：游戏结束时，你每控制 1 枚遗物额外获得 1 VP（或保留此板块计 2 VP）。',
  },
  'Ancient Might': {
    name: '远古之力',
    description: '特殊发现：游戏结束时，声望板块总分每满 3 VP 额外获得 1 VP（或保留此板块计 2 VP）。',
  },
};

const DISCOVERY_ZH_BY_ID: Record<string, { name: string; description: string }> = {
  disc_materials_6_1: DISCOVERY_ZH_BY_NAME['+6 Materials'],
  disc_materials_6_2: DISCOVERY_ZH_BY_NAME['+6 Materials'],
  disc_materials_6_3: DISCOVERY_ZH_BY_NAME['+6 Materials'],
  disc_science_5_1: DISCOVERY_ZH_BY_NAME['+5 Science'],
  disc_science_5_2: DISCOVERY_ZH_BY_NAME['+5 Science'],
  disc_science_5_3: DISCOVERY_ZH_BY_NAME['+5 Science'],
  disc_money_8_1: DISCOVERY_ZH_BY_NAME['+8 Money'],
  disc_money_8_2: DISCOVERY_ZH_BY_NAME['+8 Money'],
  disc_money_8_3: DISCOVERY_ZH_BY_NAME['+8 Money'],
  disc_multi_resource_1: DISCOVERY_ZH_BY_NAME['+2 Materials, +2 Science, +3 Money'],
  disc_multi_resource_2: DISCOVERY_ZH_BY_NAME['+2 Materials, +2 Science, +3 Money'],
  disc_money_3_gray_1: DISCOVERY_ZH_BY_NAME['+3 Money +3 Resource'],
  disc_money_3_gray_2: DISCOVERY_ZH_BY_NAME['+3 Money +3 Resource'],
  disc_ancient_tech_1: DISCOVERY_ZH_BY_NAME['Ancient Tech'],
  disc_ancient_tech_2: DISCOVERY_ZH_BY_NAME['Ancient Tech'],
  disc_ancient_tech_3: DISCOVERY_ZH_BY_NAME['Ancient Tech'],
  disc_ancient_cruiser: DISCOVERY_ZH_BY_NAME['Ancient Cruiser'],
  disc_ancient_cruiser_1: DISCOVERY_ZH_BY_NAME['Ancient Cruiser'],
  disc_ancient_cruiser_2: DISCOVERY_ZH_BY_NAME['Ancient Cruiser'],
  disc_ancient_cruiser_3: DISCOVERY_ZH_BY_NAME['Ancient Cruiser'],
  disc_ancient_orbital_1: DISCOVERY_ZH_BY_NAME['Ancient Orbital'],
  disc_ancient_orbital_2: DISCOVERY_ZH_BY_NAME['Ancient Orbital'],
  disc_ancient_monolith_1: DISCOVERY_ZH_BY_NAME['Ancient Monolith'],
  disc_ancient_warp_portal_1: DISCOVERY_ZH_BY_NAME['Ancient Warp Portal'],
  disc_ion_disruptor: DISCOVERY_ZH_BY_NAME['Ion Disruptor'],
  disc_ion_turret: DISCOVERY_ZH_BY_NAME['Ion Turret'],
  disc_plasma_turret: DISCOVERY_ZH_BY_NAME['Plasma Turret'],
  disc_soliton_charger: DISCOVERY_ZH_BY_NAME['Soliton Charger'],
  disc_ion_missile: DISCOVERY_ZH_BY_NAME['Ion Missile'],
  disc_axion_computer: DISCOVERY_ZH_BY_NAME['Axion Computer'],
  disc_antimatter_missile: DISCOVERY_ZH_BY_NAME['Antimatter Missile'],
  disc_muon_source: DISCOVERY_ZH_BY_NAME['Muon Source'],
  disc_flux_shield: DISCOVERY_ZH_BY_NAME['Flux Shield'],
  disc_conformal_drive: DISCOVERY_ZH_BY_NAME['Conformal Drive'],
  disc_nonlinear_drive: DISCOVERY_ZH_BY_NAME['Nonlinear Drive'],
  disc_shard_hull: DISCOVERY_ZH_BY_NAME['Shard Hull'],
  disc_hypergrid_source: DISCOVERY_ZH_BY_NAME['Hypergrid Source'],
  disc_inversion_shield: DISCOVERY_ZH_BY_NAME['Inversion Shield'],
  disc_soliton_missile: DISCOVERY_ZH_BY_NAME['Soliton Missile'],
  disc_rift_conductor: DISCOVERY_ZH_BY_NAME['Rift Conductor'],
  disc_jump_drive: DISCOVERY_ZH_BY_NAME['Jump Drive'],
  disc_morph_shield: DISCOVERY_ZH_BY_NAME['Morph Shield'],
  disc_artifact_codex: DISCOVERY_ZH_BY_NAME['Artifact Codex'],
  disc_ancient_might: DISCOVERY_ZH_BY_NAME['Ancient Might'],
};

export function translateShipType(shipType: string, lang: AppLanguage): string {
  if (lang !== 'zh') return shipType;
  return SHIP_TYPE_ZH[shipType.toLowerCase()] || shipType;
}

export function translateResourceType(resource: string, lang: AppLanguage): string {
  if (lang !== 'zh') return resource;
  return RESOURCE_ZH[resource.toLowerCase()] || resource;
}

export function translateGamePhase(phase: string, lang: AppLanguage): string {
  if (lang !== 'zh') return phase.replace('_', ' ');
  return PHASE_ZH[phase] || PHASE_ZH[phase.toLowerCase()] || phase.replace('_', ' ');
}

export function translateTechCategory(category: string, lang: AppLanguage): string {
  if (lang !== 'zh') return category;
  return TECH_CATEGORY_ZH[category] || category;
}

export function translateTechName(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return TECH_ZH[id]?.name || fallback;
}

export function translateTechDesc(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return TECH_ZH[id]?.description || fallback;
}

export function translatePartName(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  if (PART_ZH[id]) return PART_ZH[id];
  if (id.includes('_comp_')) return fallback.replace('Computer', '计算机');
  if (id.includes('_shield_')) return fallback.replace('Shield', '护盾');
  if (id.includes('_hull_')) return fallback.replace('Improved Hull', '强化船体').replace('Hull', '船体');
  if (id.includes('_weapon_')) {
    return fallback
      .replace('Yellow', '黄骰')
      .replace('Orange', '橙骰')
      .replace('Blue', '蓝骰')
      .replace('Red', '红骰')
      .replace('Missile', '导弹')
      .replace('Cannon', '加农炮');
  }
  return fallback;
}

export function translateFactionName(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return FACTION_ZH[id]?.name || fallback;
}

export function translateFactionTrait(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return FACTION_ZH[id]?.trait || fallback;
}

export function translateExpansionName(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return EXPANSION_ZH[id]?.name || fallback;
}

export function translateExpansionShortName(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return EXPANSION_ZH[id]?.shortName || fallback;
}

export function translateExpansionDesc(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return EXPANSION_ZH[id]?.description || fallback;
}

const PART_CATEGORY_ZH: Record<string, string> = {
  power: '能源',
  drive: '引擎',
  computer: '计算机',
  shield: '护盾',
  hull: '船体',
  weapon: '武器',
  missile: '导弹',
};

export function translatePartCategory(category: string, lang: AppLanguage): string {
  if (lang !== 'zh') return category.toUpperCase();
  return PART_CATEGORY_ZH[category.toLowerCase()] || category.toUpperCase();
}

export function translateMinorSpeciesName(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return MINOR_SPECIES_ZH[id]?.name || fallback;
}

export function translateMinorSpeciesVpDesc(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return MINOR_SPECIES_ZH[id]?.vpDescription || fallback;
}

export function translateMinorSpeciesAbility(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return MINOR_SPECIES_ZH[id]?.abilityDescription || fallback;
}

export function translateDiscoveryName(id: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  return DISCOVERY_ZH_BY_ID[id]?.name || DISCOVERY_ZH_BY_NAME[fallback]?.name || fallback;
}

export function translateDiscoveryDesc(id: string, fallback: string, lang: AppLanguage, fallbackName?: string): string {
  if (lang !== 'zh') return fallback;
  return (
    DISCOVERY_ZH_BY_ID[id]?.description ||
    (fallbackName ? DISCOVERY_ZH_BY_NAME[fallbackName]?.description : undefined) ||
    fallback
  );
}

/**
 * Translates reason strings returned by `canExchangeAmbassadors` in gameReducer.
 */
export function translateDiplomacyReason(reason: string | undefined, lang: AppLanguage): string {
  if (!reason || lang !== 'zh') return reason || '';

  if (reason === 'Diplomacy is only available in Action Phase.') return '仅可在行动阶段进行外交结盟。';
  if (reason === 'Diplomacy is only allowed in games with 4 or more players.') return '仅在 4 人及以上对局中启用外交结盟。';
  if (reason === 'Player not found.') return '未找到对应玩家。';
  if (reason === 'Cannot exchange ambassadors with yourself.') return '不能与自己交换大使。';
  if (reason === 'Already allied (+1 VP).') return '已结盟 (+1 VP)。';
  if (reason === 'Cannot establish diplomatic relations while ships are present in the same sector as the other player.') {
    return '与对方同处一个星区存在舰船时无法建立外交关系。';
  }
  if (reason === 'Players must control adjacent or connected sectors via wormholes/warp portals to establish diplomacy.') {
    return '双方须控制相邻或通过虫洞/折跃门连通的星区方可建交。';
  }

  let m = reason.match(/^(.+?) holds the Traitor Tile(?: \(([^)]+)\))?\.$/);
  if (m) return m[2] ? `${m[1]} 持有背叛者板块（${m[2]}）。` : `${m[1]} 持有背叛者板块。`;

  m = reason.match(/^(.+?) cannot exchange ambassadors \((.+?) has 0 ambassador slots\)\.$/);
  if (m) return `${m[1]} 无法交换大使（该种族无大使槽位）。`;

  m = reason.match(/^(.+?) has no available ambassador slots\.$/);
  if (m) return `${m[1]} 已无空余大使槽位。`;

  m = reason.match(/^(.+?) has already exchanged all 3 ambassador tiles\.$/);
  if (m) return `${m[1]} 已用完全部 3 枚玩家大使板块。`;

  m = reason.match(/^(.+?)'s reputation track is full\.$/);
  if (m) return `${m[1]} 的声望轨已满。`;

  m = reason.match(/^(.+?) has no population cubes available on their tracks\.$/);
  if (m) return `${m[1]} 的人口轨上已无可用人口方块。`;

  return reason;
}

export function translateNeutralBlueprintTitle(type: string, variant: string, fallback: string, lang: AppLanguage): string {
  if (lang !== 'zh') return fallback;
  const baseName =
    type === 'ancient' ? '远古舰' : type === 'guardian' ? '守护者' : '银河中心防御系统 (GCDS)';
  const varLabel = variant === 'advanced' ? ' (进阶)' : variant === 'expert' ? ' (遗迹)' : '';
  return `${baseName}${varLabel}`;
}

const DIE_COLOR_ZH: Record<string, string> = {
  yellow: '黄',
  orange: '橙',
  blue: '蓝',
  red: '红',
  purple: '紫',
};

/**
 * Formats an NPC blueprint summary (hull, initiative, weapons/missiles, computer, shield) in EN or ZH.
 */
export function translateNeutralBlueprintSummary(
  bp: {
    type: string;
    variant: string;
    name: string;
    initiative: number;
    maxHull: number;
    computerBonus: number;
    shieldBonus: number;
    weapons: Array<{ color: string; damage: number; count: number; isMissile?: boolean }>;
    summary: string;
  },
  lang: AppLanguage
): string {
  if (lang !== 'zh') return bp.summary;
  const title = translateNeutralBlueprintTitle(bp.type, bp.variant, bp.name, lang);
  const weaponStr = bp.weapons
    .map((w) => `${w.count} ${DIE_COLOR_ZH[w.color] || w.color}${w.isMissile ? '导弹' : '加农炮'}`)
    .join('、');
  const mods: string[] = [];
  if (bp.computerBonus > 0) mods.push(`命中 +${bp.computerBonus}`);
  if (bp.shieldBonus > 0) mods.push(`护盾 -${bp.shieldBonus}`);
  const modStr = mods.length > 0 ? `（${mods.join('，')}）` : '';
  return `${title}：船体 ${bp.maxHull} • 先攻 ${bp.initiative}${weaponStr ? ` • ${weaponStr}` : ''}${modStr}`;
}
