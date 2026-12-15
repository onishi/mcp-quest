import type { LoreDef } from "../types.js";

// 百科事典の項目（phase 5, 5-1）。公開の文だけを書く（秘密の事実や NPC の秘密は書かない）。
// answers は同じ排他グループの公開事実。どれかが正史になるまで「未解明」と表示する。
export const lore: LoreDef[] = [
  {
    id: "lore_riefen",
    title: "リーフェン村",
    region: "riefen",
    summary: "街道の終点にある辺境の村。石垣と麦畑、古い水車小屋がある。冒険者ギルドの小さな支部が置かれ、村の困りごとは掲示板に貼り出される。",
  },
  {
    id: "lore_riefen_goblins",
    title: "旧鉱山のゴブリン",
    region: "riefen",
    summary: "村はずれの旧鉱山にはゴブリンが住み着き、村の人々は不安を抱えている。ゴブリンたちがこの先どうなるのかは、まだ決まっていない。",
    answers: ["fact_goblins_relocated", "fact_goblins_driven_out", "fact_goblin_truce"],
  },
  {
    id: "lore_riefen_well",
    title: "広場の古井戸",
    region: "riefen",
    summary: "村の広場の古井戸は、夜になると底がぼんやりと光る。村人は気味悪がって近づかないが、この井戸をこの先どうするのかは決まっていない。",
    answers: ["fact_well_restored", "fact_well_closed", "fact_seal_in_chapel"],
  },
  {
    id: "lore_riefen_well_light",
    title: "古井戸の光の正体",
    region: "riefen",
    summary: "広場の古井戸の底の光は、一定の間隔で脈打つように明滅する。祖父の代には『井戸の底に触れるな』という言い伝えがあったが、光が何なのかを知る者はいない。",
    answers: ["fact_well_light_sleep_seal", "fact_well_light_crest"],
  },
  {
    id: "lore_riefen_ruins_origin",
    title: "丘の上の遺跡の由来",
    region: "riefen",
    summary: "丘の上の遺跡は村ができるよりずっと古い。誰が、何のために建てたのかは伝わっていない。",
    answers: ["fact_ruins_origin_lullaby", "fact_ruins_origin_graves"],
  },
  {
    id: "lore_riefen_ruins_door",
    title: "丘の上の遺跡の扉",
    region: "riefen",
    summary: "丘の上には古代の遺跡があり、その奥の扉は夜にかすかに光ると言われる。扉の向こうに何があるのかを確かめた者はまだいない。",
    answers: ["fact_ruins_door_sealed", "fact_ruins_door_opened"],
  },
  {
    id: "lore_riefen_bell",
    title: "光の教会の鐘",
    region: "riefen",
    summary: "光の教会の鐘は十年のあいだ鳴っていない。神官アランは理由を語らず、村人もいつしか鐘のない朝に慣れた。",
    answers: ["fact_chapel_bell_rings", "fact_belfry_owls"],
  },
  {
    id: "lore_weide",
    title: "宿場町ヴァイデ",
    region: "weide",
    summary: "街道と川が交わる宿場町。柳並木の通りに旅籠と問屋が軒を連ね、駅馬車の鈴が一日中鳴っている。",
  },
  {
    id: "lore_weide_bridge",
    title: "ヴァイデ川の橋",
    region: "weide",
    summary: "ヴァイデ川には橋がなく、旅人は渡し舟で川を越える。問屋組合は橋を架けたがっているが、どこに架けるのか、そもそも架けるのかは決まっていない。",
    answers: ["fact_weide_bridge_at_ford", "fact_weide_ferry_kept", "fact_greta_left_ferry"],
  },
  {
    id: "lore_weide_ferry",
    title: "渡しの継ぎ手",
    region: "weide",
    summary: "ヴァイデの渡しは、渡し守グレータが四十年ひとりで守ってきた。グレータが舟を降りたら誰が渡しを継ぐのかは、まだ誰も知らない。",
    answers: ["fact_weide_ferry_nele", "fact_weide_rope_ferry"],
  },
];
