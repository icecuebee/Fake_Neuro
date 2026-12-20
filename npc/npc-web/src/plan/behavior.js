export const BEHAVIORS = Object.freeze({
  none:'只说话，不加肢体动作', express:'随对白自由表达', nod:'点头', shake:'摇头',
  tilt_left:'歪头询问', wave:'挥手', palm_up:'摊手', hand_chest:'手放心口',
  lean_back:'向后倾身', offerHand:'伸手邀请', followHand:'用手跟随玩家右手',
  pickupCup:'自己从台座拿起杯子',
});
export const TARGETED = Object.freeze(['offerHand','followHand']);

// 玩家意图与 NPC 的行为选择分开校验。
export const HAND_INTENTS = Object.freeze({
  handshake:'可能想握手',request:'可能想向 NPC 要物品',offer:'可能想递出物品',
  help:'可能需要拉扶',stop:'示意暂停或拒绝',uncertain:'意图不明'
});

export const CUP_CHOICES=Object.freeze({accept:'口头接受',refuse:'拒绝或暂停',ask:'询问',transfer:'准备交接'});

export const MOTIVES=Object.freeze({
  help:'愿意帮忙',trust:'信任对方',own_use:'自己要用',caution:'有所顾虑',
  autonomy:'维护选择权',clarify:'需要了解用途',respect:'尊重叫停'
});
