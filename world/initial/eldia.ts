import type { ClassDef, FactDef, RoleDef, ItemDef, LocationDef, MonsterDef, NpcDef, RaceDef, SpellDef } from "../types.js";
import * as riefen from "./riefen.js";
import * as weide from "./weide.js";

export const WORLD_ID = "eldia";
export const WORLD_NAME = "エルディア";

export const INTRO =
  "剣と魔法の世界エルディア。王国の辺境にあるリーフェン村は、精霊の森と閉鎖された旧鉱山、読めない文字の刻まれた古代遺跡に囲まれた小さな村だ。" +
  "冒険者ギルドの支部があり、酒場「眠れる竜亭」には今日も依頼の噂が集まる。あなたの冒険の結果は、この世界の歴史として残り続ける。";

// 地域ごとの定義を、地域の順に連結する（順序は既存の初期化と同じ: リーフェンが先）。
export const locations: LocationDef[] = [...riefen.locations, ...weide.locations];
export const npcs: NpcDef[] = [...riefen.npcs, ...weide.npcs];
export const facts: FactDef[] = [...riefen.facts, ...weide.facts];
export const roles: RoleDef[] = [...riefen.roles, ...weide.roles];

export const items: ItemDef[] = [
  { id: "short_sword", name: "ショートソード", kind: "weapon", description: "扱いやすい片手剣。", value: 10, damage: "1d6", attackAbility: "str" },
  { id: "long_sword", name: "ロングソード", kind: "weapon", description: "戦士の標準的な剣。", value: 15, damage: "1d8", attackAbility: "str" },
  { id: "dagger", name: "ダガー", kind: "weapon", description: "身軽な者の短剣。", value: 4, damage: "1d4", attackAbility: "dex" },
  { id: "mace", name: "メイス", kind: "weapon", description: "神官の鎚矛。", value: 8, damage: "1d6", attackAbility: "str" },
  { id: "staff", name: "樫の杖", kind: "weapon", description: "魔法使いの杖。", value: 3, damage: "1d4", attackAbility: "str" },
  { id: "shortbow", name: "ショートボウ", kind: "weapon", description: "狩猟用の弓。", value: 12, damage: "1d6", attackAbility: "dex" },
  { id: "leather_armor", name: "革鎧", kind: "armor", description: "軽い革の鎧。", value: 10, armor: 1 },
  { id: "chain_mail", name: "鎖帷子", kind: "armor", description: "重いが頼れる鎧。", value: 30, armor: 3 },
  { id: "potion_minor", name: "傷薬", kind: "consumable", description: "エレナ謹製の傷薬。", value: 5, heal: "2d4+2" },
  { id: "antidote", name: "解毒薬", kind: "consumable", description: "毒消しの苦い薬。", value: 5, heal: "1d4" },
  { id: "rations", name: "保存食", kind: "consumable", description: "干し肉と堅焼きパン。", value: 1, heal: "1" },
  { id: "rope", name: "ロープ", kind: "tool", description: "丈夫な麻のロープ。", value: 1 },
  { id: "torch", name: "松明", kind: "tool", description: "暗い場所を照らす。", value: 1 },
  { id: "lantern", name: "ランタン", kind: "tool", description: "油のランタン。", value: 5 },
  { id: "thieves_tools", name: "盗賊の道具", kind: "tool", description: "錠前を開ける細工道具。", value: 10 },
  { id: "holy_symbol", name: "聖印", kind: "tool", description: "光の神の聖印。", value: 5 },
  { id: "spellbook", name: "呪文書", kind: "tool", description: "書き込みだらけの呪文書。", value: 20 },
  { id: "herb_moonleaf", name: "月光草", kind: "treasure", description: "月夜に淡く光る薬草。", value: 6 },
  { id: "old_silver_coin", name: "古い銀貨", kind: "treasure", description: "見慣れない紋章の刻まれた銀貨。", value: 3 },
  { id: "goblin_totem", name: "ゴブリンのトーテム", kind: "quest", description: "骨と羽で飾られた族長の証。", value: 0 },
  { id: "mine_map", name: "旧鉱山の地図", kind: "quest", description: "坑道が書き込まれた古い地図。", value: 0 },
  { id: "silver_ore", name: "銀鉱石", kind: "treasure", description: "旧鉱山の良質な銀鉱石。", value: 12 },
  { id: "spirit_charm", name: "精霊のお守り", kind: "treasure", description: "微かに温かい木の実のお守り。", value: 0 },
  { id: "guild_badge", name: "ギルド認定章", kind: "treasure", description: "リーフェン支部の認定冒険者の証。", value: 0 },
  { id: "fake_elixir", name: "「王都の霊薬」", kind: "quest", description: "鮮やかな青い液体の入った小瓶。甘い匂いがする。", value: 0 },
  { id: "bell_clapper", name: "鐘の舌", kind: "quest", description: "ひびを継いで磨き上げられた青銅の鐘の舌。ずしりと重い。", value: 0 },
  { id: "debt_letter", name: "督促状", kind: "quest", description: "乱暴な字で書かれた借金の取り立ての手紙。", value: 0 },
  { id: "seal_prayer", name: "封印の祈りの写し", kind: "quest", description: "教会の古い記録から書き写した祈りの文句。", value: 0 },
  { id: "tobis_satchel", name: "トビの採集袋", kind: "quest", description: "薬草が半分ほど入った小さな袋。", value: 0 },
  { id: "branch_report", name: "リーフェン支部の報告書", kind: "quest", description: "マルタの太い字で書かれた、支部の一年分の記録。封蝋が押してある。", value: 0 },
];

export const monsters: MonsterDef[] = [
  { id: "goblin", name: "ゴブリン", hp: 6, defense: 11, attack: 2, damage: "1d4", description: "小柄で狡猾な小鬼。" },
  { id: "goblin_chief", name: "ゴブリンの族長", hp: 14, defense: 13, attack: 3, damage: "1d6+1", description: "一族を率いる老練なゴブリン。" },
  { id: "giant_rat", name: "大ネズミ", hp: 4, defense: 10, attack: 1, damage: "1d3", description: "坑道に住む大きなネズミ。" },
  { id: "wolf", name: "森狼", hp: 8, defense: 12, attack: 3, damage: "1d6", description: "飢えた森の狼。" },
  { id: "cave_spider", name: "洞窟グモ", hp: 9, defense: 12, attack: 3, damage: "1d6", description: "毒牙を持つ大蜘蛛。" },
  { id: "forest_wisp", name: "迷いの鬼火", hp: 5, defense: 14, attack: 2, damage: "1d4", description: "旅人を惑わす光。" },
  { id: "bandit", name: "街道の盗賊", hp: 9, defense: 12, attack: 3, damage: "1d6", description: "革鎧に短剣の荒くれ者。" },
  { id: "skeleton", name: "骸骨兵", hp: 10, defense: 12, attack: 2, damage: "1d6", description: "遺跡を守る古い骸骨。" },
];

export const spells: SpellDef[] = [
  { id: "firebolt", name: "火矢", classes: ["mage"], mpCost: 2, kind: "attack", dice: "1d10", ability: "int", description: "炎の矢を放つ。" },
  { id: "light", name: "灯火", classes: ["mage", "cleric"], mpCost: 1, kind: "utility", ability: "int", description: "周囲を照らす光を灯す。暗所の調査が容易になる。" },
  { id: "heal", name: "癒しの祈り", classes: ["cleric"], mpCost: 2, kind: "heal", dice: "2d4+2", ability: "wil", description: "傷を癒す。" },
  { id: "smite", name: "聖撃", classes: ["cleric"], mpCost: 2, kind: "attack", dice: "1d8", ability: "wil", description: "光の力で敵を打つ。" },
];

export const races: RaceDef[] = [
  { id: "human", name: "人間", bonus: { cha: 1 }, description: "適応力に富む。" },
  { id: "elf", name: "エルフ", bonus: { per: 1 }, description: "鋭い感覚と長い寿命を持つ。" },
  { id: "dwarf", name: "ドワーフ", bonus: { wil: 1 }, description: "頑健で頑固。" },
];

export const classes: ClassDef[] = [
  {
    id: "warrior", name: "戦士", hp: 14, mp: 0,
    abilities: { str: 3, dex: 1, int: 0, wil: 1, cha: 0, per: 0 },
    trainedSkills: ["athletics", "intimidation"],
    startingItems: ["long_sword", "chain_mail", "potion_minor", "rations", "torch"],
    equipped: { weapon: "long_sword", armor: "chain_mail" }, spells: [],
  },
  {
    id: "mage", name: "魔法使い", hp: 8, mp: 8,
    abilities: { str: -1, dex: 1, int: 3, wil: 1, cha: 0, per: 1 },
    trainedSkills: ["arcana", "lore"],
    startingItems: ["staff", "spellbook", "potion_minor", "rations"],
    equipped: { weapon: "staff" }, spells: ["firebolt", "light"],
  },
  {
    id: "thief", name: "盗賊", hp: 10, mp: 0,
    abilities: { str: 0, dex: 3, int: 1, wil: 0, cha: 1, per: 2 },
    trainedSkills: ["stealth", "acrobatics", "deception", "perception"],
    startingItems: ["dagger", "shortbow", "leather_armor", "thieves_tools", "rope", "potion_minor"],
    equipped: { weapon: "dagger", armor: "leather_armor" }, spells: [],
  },
  {
    id: "cleric", name: "僧侶", hp: 12, mp: 6,
    abilities: { str: 1, dex: 0, int: 0, wil: 3, cha: 1, per: 0 },
    trainedSkills: ["medicine", "insight", "persuasion"],
    startingItems: ["mace", "leather_armor", "holy_symbol", "potion_minor", "rations"],
    equipped: { weapon: "mace", armor: "leather_armor" }, spells: ["heal", "light", "smite"],
  },
];
