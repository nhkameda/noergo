import type { Locale } from './db/types';

/**
 * The first board of a new account. It doubles as a short tour, so it is written in the
 * person's language and uses the features it describes ([[wikilinks]], tags, a to-do done,
 * a mind map with branches).
 */
export interface SeedContent {
  board: string;
  lanes: SeedLane[];
}

export interface SeedLane {
  title: string;
  inbox?: boolean;
  /**
   * The notes are a mind map: each one at the top hangs from the thought's centre, linked as
   * add_notes links a main branch. Without it they hang from nothing, as a plain column.
   */
  tree?: boolean;
  notes: SeedNote[];
}

export interface SeedNote {
  title: string;
  body?: string;
  tags?: string[];
  /** Ticked as done, to show the to-do every idea carries. */
  done?: boolean;
  /** Ideas that hang from this one, in column order; each is linked from it, as add_notes does. */
  children?: SeedNote[];
}

export const SEED: Record<Locale, SeedContent> = {
  'pt-BR': {
    board: 'Meus projetos',
    lanes: [
      {
        title: 'Entrada',
        inbox: true,
        notes: [
          { title: 'Bem-vindo ao noergo', body: 'Anote do jeito que pensa. Clique numa nota para abrir; arraste para reordenar ou mudar de pensamento.\n\nLigue uma ideia a outra escrevendo [[Mapa mental]].', tags: ['comece-aqui'] },
          { title: 'Capture rápido', body: 'A barra de captura joga tudo neste pensamento. Seus agentes também escrevem aqui.' },
        ],
      },
      {
        title: 'Fazendo',
        notes: [
          {
            title: 'Mapa mental',
            body: 'Toque no ícone de mapa no alto de um pensamento e as notas dele viram um mapa mental. Experimente em “Viagem pelo litoral”, que já vem com ramos. Solte uma ideia em cima de outra e ela passa a ser um ramo dela.',
          },
        ],
      },
      {
        title: 'Ideias',
        notes: [
          {
            title: 'Conecte um agente',
            body: 'O ChatGPT, o Claude e o Grok podem ler este quadro e escrever nele enquanto você conversa com eles, e o mapa vai crescendo na sua frente. Para conectar um deles, abra o menu da conta (o ícone de pessoa, no canto superior direito) e escolha Agentes.',
          },
        ],
      },
      {
        title: 'Viagem pelo litoral',
        tree: true,
        notes: [
          {
            title: 'Paraty',
            body: 'Três dias. Carro não entra no centro histórico, então ele fica na pousada e a gente anda a pé.',
            children: [
              { title: 'Passeio de escuna', body: 'Sai do cais no meio da manhã e volta lá pelas cinco. O almoço a bordo é cobrado à parte.', tags: ['reservar'] },
              { title: 'Trindade', body: 'Fica a uns 40 minutos ao sul. A trilha até a piscina natural do Cachadaço vale a caminhada.' },
            ],
          },
          {
            title: 'Ubatuba',
            body: 'As praias do norte, em dois dias.',
            children: [{ title: 'Picinguaba', body: 'Vila de pescadores dentro do parque estadual, com almoço de frente para o mar.' }, { title: 'Cachoeira do Prumirim' }],
          },
          {
            title: 'Ir de carro?',
            children: [{ title: 'Pela Rio-Santos', body: 'De Paraty a Ubatuba é uma hora e meia de curvas. Melhor fazer de dia.' }, { title: 'Ou de ônibus' }],
          },
          {
            title: 'Antes de ir',
            children: [{ title: 'Reservar a pousada', done: true }, { title: 'Ver a tábua de marés', body: 'Na maré alta de lua cheia, o mar entra nas ruas do centro histórico de Paraty.' }],
          },
        ],
      },
    ],
  },
  en: {
    board: 'My projects',
    lanes: [
      {
        title: 'Inbox',
        inbox: true,
        notes: [
          { title: 'Welcome to noergo', body: 'Write the way you think. Click a note to open it; drag to reorder or move it to another thought.\n\nLink one idea to another by writing [[Mind map]].', tags: ['start-here'] },
          { title: 'Quick capture', body: 'The capture bar drops everything into this thought. Your agents write here too.' },
        ],
      },
      {
        title: 'Doing',
        notes: [
          {
            title: 'Mind map',
            body: 'Press the map icon at the top of a thought and its notes turn into a mind map. Try it on “Trip along the coast”, which already has branches. Drop one idea on another and it hangs from it.',
          },
        ],
      },
      {
        title: 'Ideas',
        notes: [
          {
            title: 'Connect an agent',
            body: 'ChatGPT, Claude and Grok can read this board and write on it while you talk to them, so you watch the map grow as the conversation goes. To connect one, open the account menu (the person icon at the top right) and choose Agents.',
          },
        ],
      },
      {
        title: 'Trip along the coast',
        tree: true,
        notes: [
          {
            title: 'Paraty',
            body: 'Three days. Cars can’t go into the old town, so the car stays at the pousada and we walk.',
            children: [
              { title: 'Schooner to the islands', body: 'Leaves the pier mid-morning and is back around five. Lunch on board is extra.', tags: ['to-book'] },
              { title: 'Trindade', body: 'Forty minutes south. The trail to the natural pool at Cachadaço is worth the walk.' },
            ],
          },
          {
            title: 'Ubatuba',
            body: 'The northern beaches, over two days.',
            children: [{ title: 'Picinguaba', body: 'A fishing village inside the state park, where lunch comes with a view of the boats.' }, { title: 'Prumirim waterfall' }],
          },
          {
            title: 'Go by car?',
            children: [{ title: 'The Rio-Santos road', body: 'Paraty to Ubatuba is an hour and a half of curves. Better driven in daylight.' }, { title: 'Or take the bus' }],
          },
          {
            title: 'Before we go',
            children: [{ title: 'Book the pousada', done: true }, { title: 'Check the tide table', body: 'At high tide under a full moon, the sea runs into the streets of Paraty’s old town.' }],
          },
        ],
      },
    ],
  },
  'zh-CN': {
    board: '我的项目',
    lanes: [
      {
        title: '收件箱',
        inbox: true,
        notes: [
          { title: '欢迎使用 noergo', body: '按你的思路记录。点击笔记即可打开；拖动可以排序或移到别的想法。\n\n输入 [[思维导图]] 就能把两个想法连起来。', tags: ['从这里开始'] },
          { title: '快速记录', body: '快速记录栏会把内容放进这个想法。你的智能体也会写在这里。' },
        ],
      },
      {
        title: '进行中',
        notes: [{ title: '思维导图', body: '点击想法顶部的导图图标，里面的笔记就会变成一张思维导图。可以先打开“沿海岸线旅行”看看，它已经分好了枝。把一个点子拖到另一个上面松开，它就挂到那个点子下面。' }],
      },
      {
        title: '想法',
        notes: [
          {
            title: '连接智能体',
            body: 'ChatGPT、Claude 和 Grok 可以读取这个看板，在你跟它们聊天的同时直接写在上面，导图就在你眼前一点点长出来。要连接的话，打开账户菜单（右上角的人像图标），选择“智能体”。',
          },
        ],
      },
      {
        title: '沿海岸线旅行',
        tree: true,
        notes: [
          {
            title: '帕拉蒂',
            body: '待三天。老城里不让开车，把车停在民宿，步行逛。',
            children: [
              { title: '坐帆船游海岛', body: '上午十点多从码头出发，五点左右回来。船上的午饭另外付钱。', tags: ['要预订'] },
              { title: '特林达迪', body: '往南四十分钟车程。沿小路走到卡沙达苏天然泳池，值得走一趟。' },
            ],
          },
          {
            title: '乌巴图巴',
            body: '北边的海滩，安排两天。',
            children: [{ title: '皮辛瓜巴渔村', body: '在州立公园里面，可以坐在海边吃午饭，看渔船进出。' }, { title: '普鲁米林瀑布' }],
          },
          {
            title: '开车去？',
            children: [{ title: '走里约-桑托斯公路', body: '帕拉蒂到乌巴图巴大约一个半小时，一路都是弯道，最好白天开。' }, { title: '或者坐大巴' }],
          },
          {
            title: '出发前',
            children: [{ title: '订好民宿', done: true }, { title: '查潮汐表', body: '满月涨潮的时候，海水会漫进帕拉蒂老城的街道。' }],
          },
        ],
      },
    ],
  },
};
