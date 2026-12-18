import type { FactDef, LocationDef, NpcDef, RoleDef } from "../types.js";

// 宿場町ヴァイデ（2つめの地域、docs/phase2-design.md §5 D2）。
// リーフェンから街道を一日下った、川の渡しのある宿場町。冒険者ギルドの地方本部がある。
// ここへの道は、シナリオ weide_road の決着（fact_weide_road_open）で開く。

export const locations: LocationDef[] = [
  { id: "loc_weide", name: "宿場町ヴァイデ", region: "weide", description: "街道と川が交わる宿場町。柳並木の通りに旅籠と問屋が軒を連ね、駅馬車の鈴が一日中鳴っている。" },
  { id: "loc_weide_ferry", name: "ヴァイデの渡し", region: "weide", description: "町の手前を流れるヴァイデ川の渡し場。太い綱を張った平底の渡し舟が一艘ある。雨のあとは水が茶色く膨れる。" },
  { id: "loc_weide_guild", rumorHub: true, name: "冒険者ギルド ヴァイデ支部", region: "weide", description: "石造り二階建ての地方本部。依頼の掲示板は三枚あり、二階には監察官の執務室がある。" },
  { id: "loc_weide_inn", rumorHub: true, name: "旅籠「柳の枝亭」", region: "weide", description: "宿場でいちばん古い旅籠。広い土間に長机が並び、旅人の噂が集まる。" },
  { id: "loc_weide_market", name: "問屋通り", region: "weide", description: "荷車と問屋の並ぶ通り。王都と辺境の品が、ここで値を付け替えられる。" },
  { id: "loc_weide_stable", name: "駅馬車の厩", region: "weide", description: "駅馬車と替え馬の厩。御者たちが馬の世話をしながら街道の様子を話している。" },
];

export const npcs: NpcDef[] = [
  { id: "npc_veit", manner: "几帳面で抑揚の少ない話し方。数字と記録を重んじるが、話は最後まで聞く。", rumors: ["本部は辺境の支部を三つ閉めるつもりだ", "記録に残らない仕事は、無かったのと同じに扱われる"], name: "監察官ファイト", role: "ギルド本部の監察官", location: "loc_weide_guild", publicProfile: "王都のギルド本部から派遣された監察官。辺境の支部の存廃を見定めている。", goals: ["支部の存廃を公平に決める"], fears: ["記録だけで判断して、現場を見誤ること"], secrets: ["自身も辺境の小さな支部の出身で、閉鎖には気が進まない"] },
  { id: "npc_oskar", manner: "陽気で声が大きい。馬の名前を人の名前のように呼ぶ。", rumors: ["ヴァイデの渡しは、雨のあとは昼まで待て", "リーフェンまでの便は、もう半年走らせていない"], name: "オスカー", role: "駅馬車の御者", location: "loc_weide_stable", publicProfile: "ヴァイデとリーフェンを結ぶ郵便馬車の御者。二頭の栗毛を家族のように扱う。", goals: ["リーフェン便を再開する"], fears: ["街道で馬を失うこと"], secrets: [] },
  { id: "npc_ines", manner: "おっとりしているが、宿の切り盛りの話になると早口になる。", rumors: ["リーフェンの妹からの手紙は、いつも噂話でいっぱい", "渡しのグレータさんは、川の機嫌が分かるのよ"], name: "イネス", role: "旅籠の女将", location: "loc_weide_inn", publicProfile: "柳の枝亭の女将。リーフェンの宿屋の女将ヒルダの姉。", goals: ["妹の村と行き来できるようにする"], fears: [], secrets: [] },
  { id: "npc_greta", manner: "ぶっきらぼうで、川のことを生き物のように話す。", rumors: ["川は機嫌が悪いときに渡るもんじゃない", "昔は上流に浅瀬があった。今は柳の根の向こうだ"], name: "グレータ", role: "渡し守", location: "loc_weide_ferry", publicProfile: "四十年ヴァイデの渡しを守る老婆。川の水位を見るのは誰より早い。", goals: ["渡しで人を死なせない"], fears: ["増水の夜"], secrets: [] },
  { id: "npc_ulrich", manner: "愛想がよく、何でも損得で言い直す。", rumors: ["辺境の品は、運ぶ手間さえなければ儲かる", "街道が物騒だと、保険の掛け金が上がって困る"], name: "ウルリヒ", role: "問屋の組合長", location: "loc_weide_market", publicProfile: "ヴァイデの問屋組合をまとめる商人。宿場の顔役。", goals: ["辺境との商いを広げる"], fears: ["荷を失うこと"], secrets: ["街道の盗賊に、自分の組合の荷だけ見逃してもらう金を払っていた"] },
  { id: "npc_nele", manner: "早口で、聞いた話をすぐ誰かに話したがる。", rumors: ["監察官さん、夜中まで帳簿を読んでるんだって", "問屋通りの裏に、王都から来た変な学者が泊まってる"], name: "ネーレ", role: "伝令の少女", location: "loc_weide", publicProfile: "宿場の伝令を引き受ける少女。足が速く、町の噂に詳しい。", goals: ["王都で伝令になる"], fears: [], secrets: [] },
];

export const facts: FactDef[] = [
  { id: "fact_weide_road_open", text: "リーフェンと宿場町ヴァイデを結ぶ郵便馬車の便が、半年ぶりに再開した。", visibility: "public" },
  { id: "fact_riefen_branch_kept", text: "冒険者ギルドのリーフェン支部は本部の監察を通り、支部として存続することが決まった。", visibility: "public", group: "riefen_branch_fate" },
  { id: "fact_riefen_branch_annexed", text: "冒険者ギルドのリーフェン支部は、ヴァイデ支部の出張所になった。週に一度の馬車便で、宿場の依頼も届くようになった。", visibility: "public", group: "riefen_branch_fate" },
  { id: "fact_ulrich_paid_bandits", text: "問屋組合長ウルリヒは、街道の盗賊に毎月見逃し料を払い、組合の荷だけを通してもらっていた。", visibility: "secret" },
  { id: "fact_ulrich_exposed", text: "問屋組合長ウルリヒが盗賊に見逃し料を払っていたことが市場で暴かれ、ウルリヒは組合長を退いた。組合は小さな行商人にも開かれた。", visibility: "public", group: "ulrich_fate" },
  { id: "fact_weide_small_traders_guild", text: "ヴァイデの問屋組合に、保証人も積立金も要らない『小さな行商人の部』ができた。", visibility: "public", group: "ulrich_fate" },
  { id: "fact_ulrich_secret_kept", text: "荷を失った行商人イーダは、問屋組合から見舞金を受け取って宿場を去った。", visibility: "public", group: "ulrich_fate" },
  { id: "fact_weide_bridge_at_ford", text: "ヴァイデ川の橋は、問屋通りの近くではなく、上流の柳の根の浅瀬に架けられることになった。", visibility: "public", group: "weide_bridge_fate" },
  { id: "fact_weide_ferry_kept", text: "ヴァイデ川に橋を架ける話は見送られ、渡し守グレータの渡しが残った。", visibility: "public", group: "weide_bridge_fate" },
  { id: "fact_greta_left_ferry", text: "渡し守グレータは測量の杭を抜いた咎で弁償を命じられ、四十年守った渡しをやめた。橋は問屋通りの近くに架けられる。", visibility: "public", group: "weide_bridge_fate" },
  { id: "fact_weide_flood_all_saved", text: "増水の夜、ヴァイデ川の中洲に取り残された郵便馬車の御者と客、二頭の馬が、冒険者に助け出された。", visibility: "public", group: "weide_flood_fate" },
  // phase 4, 4-4: the flood night can take the ferry keeper (only while this question is still open)
  { id: "fact_weide_flood_greta_lost", text: "増水の夜、中洲の人々は助かったが、渡し守グレータは舟とともに流され、行方が分からなくなった。", visibility: "public", group: "weide_flood_fate", spread: { regions: ["weide", "riefen"] } },
  // phase 4, 4-3: the ferry without a keeper (established by the daily consequence job) and who takes it over
  { id: "fact_weide_ferry_vacant", text: "ヴァイデの渡しを守る者がいなくなった。舟は岸につながれたままだ。", visibility: "public" },
  { id: "fact_weide_ferry_nele", text: "伝令の少女ネーレが、ヴァイデの渡しを継いだ。王都へ行く夢は、橋が架かるまでお預けだという。", visibility: "public", group: "weide_ferry_successor", spread: { regions: ["weide", "riefen"] }, supersedes: ["fact_weide_ferry_vacant"] },
  { id: "fact_weide_rope_ferry", text: "ヴァイデ川に綱が張られ、宿場の皆で舟を引く綱渡しになった。費用は問屋組合と旅籠が持つ。", visibility: "public", group: "weide_ferry_successor", spread: { regions: ["weide", "riefen"] }, supersedes: ["fact_weide_ferry_vacant"] },
  { id: "fact_weide_flood_coach_lost", text: "増水の夜、ヴァイデ川の中洲に取り残された郵便馬車の御者と客は助け出されたが、馬車と二頭の馬は流された。", visibility: "public", group: "weide_flood_fate" },
];

/** Roles of the post town (phase 4, 4-2). */
export const roles: RoleDef[] = [
  {
    id: "role_weide_ferry", name: "ヴァイデの渡し守", region: "weide", holders: ["npc_greta"], need: "ヴァイデの渡しを守る者がいない。川を渡る手段が要る。",
    vacatedBy: ["fact_greta_left_ferry"], vacancyFact: "fact_weide_ferry_vacant", fillFacts: ["fact_weide_ferry_nele", "fact_weide_rope_ferry"],
  },
  { id: "role_weide_coach", name: "駅馬車の御者", region: "weide", holders: ["npc_oskar"], need: "ヴァイデとリーフェンを結ぶ駅馬車を走らせる者がいない。" },
  { id: "role_weide_inn", name: "柳の枝亭の女将", region: "weide", holders: ["npc_ines"], need: "宿場の旅籠を切り盛りする者がいない。旅人の泊まる場所が要る。" },
  { id: "role_weide_market", name: "問屋の組合長", region: "weide", holders: ["npc_ulrich"], need: "ヴァイデの問屋組合をまとめる者がいない。市場の取り決めが宙に浮いている。" },
  { id: "role_weide_messenger", name: "宿場の伝令", region: "weide", holders: ["npc_nele"], need: "宿場の伝令を引き受ける者がいない。知らせが届くのが遅れている。" },
];
