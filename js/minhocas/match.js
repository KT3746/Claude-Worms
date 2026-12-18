/**
 * A partida: mundo, equipes, ordem de jogo, vento, água e regras.
 *
 * É aqui que os módulos puros se encontram com a câmera, as partículas e o
 * som. A lógica que dá para testar sem navegador mora nos outros arquivos —
 * este é o fio que costura tudo.
 */

import { createRng, randomSeed } from '../engine/rng.js';
import { sfx } from '../engine/audio.js';

import { gerarTerreno } from './terrain-gen.js';
import { createTerrain } from './terrain.js';
import { createTurnMachine, FASE } from './turn.js';
import { ARMAS, MINI_FRAGMENTO, BOMBA_AEREA, armaPorId, armaSeguinte, municaoRestante } from './weapons.js';
import { createProjectile, atualizarProjetil, projetilParado, desenharProjetil } from './projectile.js';
import { explosao } from './damage.js';
import { GRAVIDADE, ARRASTO, interseccaoSegmentoCirculo } from './ballistics.js';
import * as Worm from './worm.js';
import * as Rope from './rope.js';
import * as Caixa from './crate.js';

const NOMES = [
  'Tico', 'Bala', 'Rabo', 'Zé', 'Pipa', 'Nino', 'Vovô', 'Chico',
  'Dona', 'Lelê', 'Bento', 'Tuca', 'Juju', 'Meme', 'Zóio', 'Pila',
];

/** Explosão da minhoca que morre — é o que encadeia mortes. */
const EXPLOSAO_DE_MORTE = { raio: 1.9, dano: 28, impulso: 8 };

/**
 * Morte súbita: quanto a água sobe no primeiro turno depois dela, e quanto
 * essa subida cresce a cada turno seguinte.
 *
 * Só o valor fixo de 0,22 m não decidia partida nenhuma: num mapa de 45 m
 * com o relevo lá pelos 20, alagar o terreno levava ~90 turnos DEPOIS da
 * morte súbita — no teste de 30 partidas de IA contra IA, um terço passava
 * de 70 turnos sem acabar. Subindo cada vez mais rápido, a maré fecha o
 * cerco em ~25 turnos: o começo continua manso (dá tempo de reagir e subir
 * o morro) e o fim é inevitável, que é o ponto da morte súbita.
 */
const SUBIDA_AGUA = 0.22;
const ACELERACAO_AGUA = 0.06;

/**
 * Faixa do zoom ajustável pelo jogador (`comandos.ajustarZoom`). O mapa tem
 * 160 m de largura — mesmo no piso antigo (0,5) um celular via uns 30 m de
 * cada vez, o suficiente pra nunca ver um adversário a mais de 15 m e
 * obrigar a mirar às cegas contra qualquer alvo mais distante. 0,15 mostra
 * uns 100 m num celular comum (bem mais que a maioria das distâncias reais
 * entre duas minhocas) sem precisar segurar "ver o mapa" o jogo inteiro;
 * 1,2 continua mais perto que o padrão de sempre, pra quem quer precisão em
 * vez de contexto.
 */
const ZOOM_MIN = 0.15;
const ZOOM_MAX = 1.2;
const PASSO_ZOOM = 0.1;

/** Cadência dos sons de passo e do sopro do jetpack, em segundos — rápido
 * demais e vira um zumbido; devagar demais e ninguém associa o som ao gesto. */
const INTERVALO_PASSO = 0.28;
const INTERVALO_JATO = 0.16;

/**
 * Pavio inicial de cada turno, em segundos — o mesmo que a granada declara.
 * Vinha de `ARMAS[1].pavio`, mas `ARMAS[1]` é o MORTEIRO, que não tem pavio
 * nenhum: todo turno começava com `estado.pavio = undefined`, e o HUD
 * escrevia "pavio undefineds" enquanto nenhum dos botões 1–5 aparecia
 * marcado. Ler da arma por id não quebra de novo se a tabela mudar de ordem.
 */
const PAVIO_PADRAO = armaPorId('granada').pavio;

/**
 * Caixas de vida de paraquedas: chance de cair uma no começo de cada turno
 * (a partir do segundo — o primeiro é só de posicionar a mira) e quantas
 * podem estar no mapa ao mesmo tempo, para o céu não virar uma chuva delas.
 */
const CHANCE_CAIXA = 0.35;
const MAX_CAIXAS = 3;

/** Quanto dura o anel da onda de choque de uma explosão, em segundos. */
const DURACAO_ONDA = 0.35;

/** Quanto tempo o número de dano/cura fica flutuando, em segundos. */
const DURACAO_NUMERO = 1.6;

/** O "avião" do ataque aéreo é só efeito visual — nunca colide com nada.
 * Cruza a tela nesta velocidade e some sozinho depois deste tempo. */
const VELOCIDADE_AVIAO = 30; // m/s
const DURACAO_AVIAO = 2.6; // s

/** Forma de uma nuvem: deslocamento e raio de cada bolha, em unidades de escala. */
const BOLHAS_DE_NUVEM = [
  [-1.6, 0.15, 0.85],
  [-0.6, -0.25, 1.15],
  [0.6, -0.1, 1.0],
  [1.7, 0.2, 0.75],
];

export function createMatch({
  semente = randomSeed(),
  equipes = [
    { nome: 'Vermelhos', minhocas: 4 },
    { nome: 'Azuis', minhocas: 4 },
  ],
  camera,
  particles,
  motionEnabled = true,
  tempoTurno = 45,
  zoom = 1,
  caixas = true,
} = {}) {
  const rng = createRng(semente);
  // Sorteio das caixas num gerador à parte, derivado da mesma semente: a
  // partida continua reprodutível, e ligar/desligar as caixas não muda o
  // vento, os nomes nem as jogadas da IA de uma semente conhecida.
  const rngCaixas = createRng(`${semente}:caixas`);
  const dados = gerarTerreno({ rng });
  const terreno = createTerrain(dados);
  terreno.repintarTudo(); // ainda na tela de carregamento: nenhum quadro de jogo paga por isto

  camera.setBounds({ minX: 0, maxX: terreno.largura, minY: 0, maxY: terreno.altura });

  // ---------------------------------------------------------- equipes

  const nomesDisponiveis = rng.shuffle([...NOMES]);
  let contadorNomes = 0;

  const pontos = escolherNascimentos(
    terreno.nascimentos,
    equipes.reduce((n, e) => n + e.minhocas, 0),
    rng,
  );

  let p = 0;
  const times = equipes.map((cfg, indice) => {
    const minhocas = [];
    for (let i = 0; i < cfg.minhocas; i += 1) {
      const ponto = pontos[p] ?? terreno.nascimentos[0];
      p += 1;
      minhocas.push(Worm.createWorm({
        nome: nomesDisponiveis[contadorNomes++ % nomesDisponiveis.length],
        equipe: indice,
        x: ponto.x,
        y: ponto.y + 0.1,
      }));
    }
    return {
      nome: cfg.nome,
      indice,
      cores: Worm.coresDaEquipe(indice),
      minhocas,
      atual: -1,
      // Time de mentira: joga sozinho pelo `ai.js`, sem teclado nem toque.
      // Ver `criarAdversarioIA` em `ai.js` e a seleção na tela de configuração.
      ia: cfg.ia === true,
      get vida() {
        return minhocas.reduce((s, w) => s + (w.vivo ? Math.max(0, w.vida) : 0), 0);
      },
      get viva() {
        return minhocas.some((w) => w.vivo);
      },
    };
  });

  const todas = times.flatMap((t) => t.minhocas);

  // ------------------------------------------------------------ estado

  const estado = {
    semente,
    terreno,
    times,
    todas,
    projeteis: [],
    criaturas: [],  // corpos dirigíveis que andam sozinhos (a ovelha)
    caixas: [],     // caixas de vida de paraquedas — ver crate.js
    turnosJogados: 0,
    tracos: [],     // traços visuais de tiros instantâneos (escopeta, sniper)
    numeros: [],    // dano/cura flutuando sobre a minhoca — ver `mostrarNumero`
    ondas: [],      // anéis de onda de choque das explosões — ver `detonar`
    clarao: 0,      // 0..1, clarão da tela depois de uma explosão grande
    vento: 0,
    nivelAgua: terreno.nivelAgua,
    ativa: null,
    equipeDaVez: -1,
    arma: ARMAS[0],
    pavio: 3,
    carga: 0,
    carregando: false,
    corda: null,            // {x,y,vx,vy,pivos,sentidos,L,limiteMin,limiteMax} enquanto presa
    jetpackCombustivel: 0,
    mensagem: '',
    tempoMensagem: 0,
    motionEnabled,
    // Multiplica toda escala de câmera de mira/acompanhamento abaixo — 1 é o
    // padrão de sempre, menor afasta a câmera pra ver mais mapa em volta
    // da minhoca (útil sobretudo no celular, onde a tela é pequena e o
    // inimigo fica fora da vista com o zoom padrão). Ajustável em jogo por
    // `comandos.ajustarZoom()`, e persistido em `save.settings.zoom`.
    zoom: Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(zoom * 100) / 100)),
    // Desvio horizontal manual da câmera em relação à minhoca ativa — ver
    // `comandos.panCamera`. Zerado a cada novo turno, em `aoPreparar`.
    panOffsetX: 0,
    // Contadores regressivos dos sons de passo e de sopro do jetpack — ver
    // `INTERVALO_PASSO`/`INTERVALO_JATO` e os comandos `andar`/`impulsoJetpack`.
    tempoPasso: 0,
    tempoJato: 0,
    // O "avião" cosmético do ataque aéreo enquanto cruza a tela — null fora
    // de um chamado. Ver `chamarAtaqueAereo` e `atualizarAviao`.
    aviao: null,
    tempoAgua: 0,
    subidasDeAgua: 0, // quantas vezes a maré já subiu — ver ACELERACAO_AGUA
    fimDeJogo: false,
    vencedor: null,
    usos: {},       // "equipe:arma" -> vezes usadas, para armas de munição limitada
  };

  const COMBUSTIVEL_JETPACK = armaPorId('jetpack').combustivel;

  const ambiente = () => ({ gravidade: GRAVIDADE, arrasto: ARRASTO, vento: estado.vento });

  // ------------------------------------------------------- turnos

  const turnos = createTurnMachine({
    tempoTurno,
    equipes: times.length,
    hooks: {
      aoPreparar() {
        estado.carga = 0;
        estado.carregando = false;
        estado.corda = null;
        estado.jetpackCombustivel = COMBUSTIVEL_JETPACK;
        estado.arma = ARMAS[0];
        estado.pavio = PAVIO_PADRAO;
        estado.vento = Math.round(rng.range(-9, 9) * 10) / 10;
        sfx.ambienteVento(estado.vento);
        sfx.cargaParar();
        estado.ativa = proximaMinhoca();
        estado.panOffsetX = 0; // cada turno começa centrado — nenhum passeio de câmera sobra do turno anterior
        estado.aviao = null; // segurança: não devia sobrar de um turno pro outro, mas evita um avião fantasma
        if (estado.ativa) {
          camera.lookAt(estado.ativa.x, estado.ativa.y + 1, 26 * estado.zoom);
          sfx.vez();
        }
        estado.turnosJogados += 1;
        talvezSoltarCaixa();
      },
      aoDisparar() {
        estado.carregando = false;
        sfx.cargaParar();
      },
      aoResolver: resolverConsequencias,
      aoMorteSubita() {
        anunciar('Morte súbita! A água está subindo.');
        sfx.sirene();
      },
      aoSubirAgua() {
        estado.subidasDeAgua += 1;
        estado.nivelAgua += SUBIDA_AGUA + ACELERACAO_AGUA * (estado.subidasDeAgua - 1);
      },
      aoFim(vencedor) {
        estado.fimDeJogo = true;
        estado.vencedor = vencedor;
      },
    },
  });

  function proximaMinhoca() {
    for (let salto = 1; salto <= times.length; salto += 1) {
      const idx = (estado.equipeDaVez + salto) % times.length;
      const time = times[idx];
      if (!time.viva) continue;
      estado.equipeDaVez = idx;
      for (let k = 1; k <= time.minhocas.length; k += 1) {
        const j = (time.atual + k) % time.minhocas.length;
        if (time.minhocas[j].vivo) {
          time.atual = j;
          return time.minhocas[j];
        }
      }
    }
    return null;
  }

  function talvezSoltarCaixa() {
    if (!caixas || estado.turnosJogados < 2 || estado.caixas.length >= MAX_CAIXAS) return;
    if (rngCaixas.next() >= CHANCE_CAIXA) return;
    const pouso = Caixa.sortearPouso(terreno, estado.nivelAgua, rngCaixas);
    if (!pouso) return;
    estado.caixas.push(Caixa.createCrate(pouso));
    sfx.paraquedas(panDe(pouso.x));
    anunciar('Caixa de vida caindo!', 1.8);
  }

  /** Toda minhoca viva que encosta numa caixa a pega — não só a da vez. */
  function atualizarCaixas(dt) {
    const env = { gravidade: GRAVIDADE, vento: estado.vento, largura: terreno.largura };
    for (let i = estado.caixas.length - 1; i >= 0; i -= 1) {
      const c = estado.caixas[i];
      Caixa.atualizarCaixa(c, terreno, dt, env);

      if (c.y < estado.nivelAgua) {
        respingar(c.x, estado.nivelAgua);
        sfx.respingo(panDe(c.x));
        estado.caixas.splice(i, 1);
        continue;
      }

      const quem = todas.find((w) => w.vivo && Caixa.tocaCaixa(c, w, Worm.LARGURA, Worm.ALTURA));
      if (quem) {
        quem.vida += c.valor;
        mostrarNumero(quem, c.valor);
        anunciar(`${quem.nome} pegou +${c.valor} de vida.`, 1.8);
        sfx.caixa(panDe(c.x));
        for (let k = 0; k < 14; k += 1) {
          particles.spawn({
            x: c.x, y: c.y + Caixa.LADO / 2,
            vx: rngCaixas.range(-1.5, 1.5), vy: rngCaixas.range(1, 3.5),
            life: rngCaixas.range(0.5, 1), size: rngCaixas.range(0.06, 0.13),
            color: k % 2 ? '#ff6b5e' : '#ffffff', gravity: 3, drag: 1,
          });
        }
        estado.caixas.splice(i, 1);
      }
    }
  }

  /**
   * Número flutuante sobre a minhoca: vermelho para dano, verde para cura.
   * Vários acertos no mesmo instante (os chumbos da escopeta, explosão em
   * cadeia) somam num número só, em vez de empilhar vários ilegíveis.
   */
  function mostrarNumero(w, valor) {
    const v = Math.round(valor);
    if (v === 0) return;
    const recente = estado.numeros.find((n) => n.corpo === w && n.tempo < 0.25 && Math.sign(n.valor) === Math.sign(v));
    if (recente) {
      recente.valor += v;
      return;
    }
    estado.numeros.push({ corpo: w, x: w.x, y: w.y + Worm.ALTURA + 1.1, valor: v, tempo: 0 });
  }

  function anunciar(texto, segundos = 2.6) {
    estado.mensagem = texto;
    estado.tempoMensagem = segundos;
  }

  // ---------------------------------------------------- consequências

  /**
   * Roda entre o "tudo parou" e o próximo turno: mata quem chegou a zero,
   * afoga quem passou da linha d'água e devolve `true` se algo aconteceu —
   * o que faz a máquina esperar tudo assentar de novo (mortes em cadeia).
   */
  function resolverConsequencias() {
    let houve = false;

    for (const w of todas) {
      if (!w.vivo) continue;

      // Uma minhoca que morre ainda presa na corda não pode deixar a corda
      // pendurada nela: sem isto, `estado.corda` continuaria apontando para
      // um corpo morto, e o jogo nunca mais conseguiria soltar nem prender
      // de novo. `detonar()` já cobre a morte por dano (mesma checagem,
      // repetida para cada minhoca afetada pelo próprio estilhaço, e a
      // vítima sempre está no raio da sua própria explosão) — aqui cobre
      // também o afogamento, que nunca passa por `detonar()`.
      if (w === estado.ativa && estado.corda && (w.y < estado.nivelAgua || w.vida <= 0)) {
        largarCorda();
      }

      if (w.y < estado.nivelAgua) {
        w.vivo = false;
        respingar(w.x, estado.nivelAgua);
        sfx.respingo(panDe(w.x));
        anunciar(`${w.nome} se afogou.`);
        houve = true;
        continue;
      }

      if (w.vida <= 0) {
        w.vivo = false;
        w.vida = 0;
        sfx.morte(panDe(w.x));
        detonar(w.x, w.y + Worm.ALTURA * 0.4, EXPLOSAO_DE_MORTE);
        anunciar(`${w.nome} explodiu.`);
        houve = true;
      }
    }

    return houve;
  }

  /**
   * Uma mina assentada (`apoiado`) já não está "em jogo" para efeito de
   * turno — ela é uma armadilha que fica no mapa por rodadas, esperando
   * alguém chegar perto. Contá-la como projétil ativo travaria o turno para
   * sempre, já que nada garante que ela vá explodir logo.
   */
  function bloqueiaTurno(p) {
    return !(p.arma.assentaSemExplodir && p.apoiado);
  }

  function contexto() {
    const vivas = times.filter((t) => t.viva);
    const emJogo = estado.projeteis.filter(bloqueiaTurno);
    return {
      tudoParado: todas.every(Worm.estaParada) && estado.projeteis.every(projetilParado),
      // A ovelha conta como "no ar" enquanto existir, mesmo andando parada
      // no acumulador de física — senão o turno passaria com ela a meio caminho.
      projeteisAtivos: emJogo.length + estado.criaturas.length,
      equipesVivas: vivas.length,
      equipeVencedora: vivas.length === 1 ? vivas[0] : null,
    };
  }

  // ------------------------------------------------------- explosões

  /** O meio do tronco da minhoca — `w.x/w.y` são os PÉS. Ver `explosao`. */
  const centroDoCorpo = (w) => ({ x: w.x, y: w.y + Worm.ALTURA * 0.5 });

  function detonar(x, y, arma) {
    terreno.explodir(x, y, arma.raio);

    // Caixa pega pela explosão se desmancha em lascas — a vida se perde.
    for (let i = estado.caixas.length - 1; i >= 0; i -= 1) {
      const c = estado.caixas[i];
      if (!Caixa.explosaoPega(c, x, y, arma.raio)) continue;
      for (let k = 0; k < 10; k += 1) {
        particles.spawn({
          x: c.x, y: c.y + Caixa.LADO / 2,
          vx: rngCaixas.range(-4, 4), vy: rngCaixas.range(1, 6),
          life: rngCaixas.range(0.5, 1.1), size: rngCaixas.range(0.06, 0.14),
          color: k % 3 ? '#b07a45' : '#e8e2d4', gravity: 11, drag: 0.5,
        });
      }
      estado.caixas.splice(i, 1);
    }

    for (const efeito of explosao(todas, x, y, arma, centroDoCorpo)) {
      const w = efeito.corpo;
      w.vida -= efeito.dano;
      w.piscar = 0.45;
      mostrarNumero(w, -efeito.dano);

      // Uma explosão perto de quem está pendurado na corda tem de soltá-la
      // primeiro: `Worm.empurrar` força `estado = 'voando'`, mas sem largar
      // a corda aqui `estado.corda` continuaria presa e, no próximo quadro,
      // `Rope.passo` reescreveria x/y/vx/vy por cima do empurrão, anulando
      // o impacto da explosão.
      if (w === estado.ativa && estado.corda) largarCorda();

      Worm.empurrar(w, efeito.impulso.x, efeito.impulso.y);
      if (efeito.dano > 4) sfx.ai(panDe(w.x));
    }

    // Detritos com a cor de quem foi atingido, fumaça e clarão.
    const quantidade = Math.round(24 + arma.raio * 12);
    for (let i = 0; i < quantidade; i += 1) {
      const a = rng.range(0, Math.PI * 2);
      const v = rng.range(2, 4 + arma.raio * 2.2);
      particles.spawn({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v + 2,
        life: rng.range(0.5, 1.4),
        size: rng.range(0.05, 0.16),
        color: i % 4 === 0 ? '#6aa84f' : '#96653e',
        gravity: 11,
        drag: 0.5,
      });
    }
    for (let i = 0; i < 14; i += 1) {
      particles.spawn({
        x: x + rng.range(-arma.raio, arma.raio) * 0.5,
        y: y + rng.range(-arma.raio, arma.raio) * 0.5,
        vx: rng.range(-1.2, 1.2),
        vy: rng.range(0.6, 2.4),
        life: rng.range(0.7, 1.6),
        size: rng.range(0.2, 0.5),
        color: 'rgba(226, 226, 226, 0.45)',
        gravity: -1.2,
        drag: 1.6,
      });
    }

    // Bola de fogo: núcleo claro e chamas laranja com mistura aditiva, e
    // brasas que voam longe e se apagam encolhendo.
    const fogo = Math.round(10 + arma.raio * 8);
    for (let i = 0; i < fogo; i += 1) {
      const a = rng.range(0, Math.PI * 2);
      const v = rng.range(0.5, 2 + arma.raio);
      particles.spawn({
        x: x + Math.cos(a) * arma.raio * 0.2,
        y: y + Math.sin(a) * arma.raio * 0.2,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v + 1,
        life: rng.range(0.18, 0.45),
        size: rng.range(0.2, 0.25 + arma.raio * 0.18),
        color: i % 5 === 0 ? '#ffe7a0' : i % 5 < 3 ? '#ff9a3c' : '#e8501f',
        gravity: -2,
        drag: 3,
        aditivo: true,
        encolhe: true,
      });
    }
    for (let i = 0; i < 8 + arma.raio * 4; i += 1) {
      const a = rng.range(0, Math.PI);
      const v = rng.range(4, 7 + arma.raio * 2);
      particles.spawn({
        x, y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: rng.range(0.5, 1.2),
        size: rng.range(0.04, 0.08),
        color: '#ffcf6b',
        gravity: 9,
        drag: 0.4,
        aditivo: true,
        encolhe: true,
      });
    }
    estado.ondas.push({ x, y, raioMax: arma.raio * 2.2, tempo: 0 });
    if (estado.motionEnabled) estado.clarao = Math.min(0.6, estado.clarao + arma.raio * 0.12);

    camera.addShake(Math.min(1, arma.raio * 0.22));
    sfx.explosao(arma.raio, panDe(x));

    // Granada de fragmentação: a explosão principal acontece igual à de
    // qualquer outra granada, e além dela nascem pedaços menores que se
    // espalham e explodem sozinhos pouco depois.
    if (arma.cacho) {
      for (let i = 0; i < arma.cacho.quantidade; i += 1) {
        const angulo = rng.range(0, Math.PI * 2);
        const velocidade = rng.range(arma.cacho.velocidadeMin, arma.cacho.velocidadeMax);
        estado.projeteis.push(createProjectile({
          arma: MINI_FRAGMENTO,
          x,
          y,
          vx: Math.cos(angulo) * velocidade,
          vy: Math.abs(Math.sin(angulo)) * velocidade + 1.5, // sempre espalha para cima
          pavio: arma.cacho.pavio,
        }));
      }
    }
  }

  /**
   * Posição horizontal de um ponto do mundo, convertida em pan estéreo (-1
   * esquerda, 1 direita) — pra explosão, tiro ou respingo ganharem lugar no
   * espaço, não só volume. Usa a câmera de verdade (não a posição no mapa),
   * então uma explosão fora da tela some quase inteira pro lado certo, e uma
   * bem no centro da mira sai igual nos dois ouvidos.
   */
  function panDe(x) {
    const s = camera.toScreen(x, 0);
    return Math.max(-1, Math.min(1, (s.x - camera.width / 2) / (camera.width / 2)));
  }

  function respingar(x, y) {
    for (let i = 0; i < 26; i += 1) {
      particles.spawn({
        x: x + rng.range(-0.4, 0.4),
        y,
        vx: rng.range(-2.4, 2.4),
        vy: rng.range(2.5, 6.5),
        life: rng.range(0.4, 1),
        size: rng.range(0.05, 0.13),
        color: '#7fc4e8',
        gravity: 12,
        drag: 0.6,
      });
    }
  }

  // ---------------------------------------------------------- comandos

  const comandos = {
    andar(dir, dt) {
      if (!podeAgir()) return;

      // Na corda, ←/→ não andam — dão um empurrão para "bombear" o balanço.
      if (estado.corda) {
        estado.corda.vx += dir * 5 * dt;
        estado.ativa.direcao = dir;
        return;
      }
      // De jetpack ligado e no ar, ←/→ empurram de lado em vez de andar
      // (Worm.andar já não faz nada com a minhoca voando, então isto só
      // acrescenta controle, nunca compete com o andar normal no chão).
      if (estado.arma.acao === 'jetpack' && estado.ativa.estado === 'voando') {
        estado.ativa.vx += dir * estado.arma.empuxoLateral * dt;
        estado.ativa.direcao = dir;
        return;
      }

      const w = estado.ativa;
      const xAntes = w.x;
      Worm.andar(w, terreno, dir, dt);

      // Passo sonoro só quando anda de verdade (não contra uma parede ou no
      // ar) e num ritmo de passada, não a cada quadro de física — senão
      // vira um zumbido contínuo enquanto a tecla fica segurada.
      if (w.x !== xAntes) {
        estado.tempoPasso -= dt;
        if (estado.tempoPasso <= 0) {
          estado.tempoPasso = INTERVALO_PASSO;
          sfx.passo(panDe(w.x));
        }
      }
    },

    mirar(delta) {
      if (!podeAgir()) return;

      // Presa na corda, ↑/↓ encolhem/alongam em vez de mirar — é assim que
      // se sobe e desce pendurado.
      if (estado.corda) {
        estado.corda = Rope.ajustarComprimento(estado.corda, -delta * 4, {
          comprimentoMin: estado.corda.limiteMin,
          comprimentoMax: estado.corda.limiteMax,
        });
        return;
      }
      const w = estado.ativa;
      w.angulo = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, w.angulo + delta));
    },

    virar(dir) {
      if (!podeAgir()) return;
      estado.ativa.direcao = dir;
    },

    /**
     * Um passo de zoom: `direcao` negativa afasta a câmera (mais mapa à
     * vista), positiva aproxima. Devolve o novo zoom, para persistir, ou
     * `null` se já estava no limite e nada mudou.
     *
     * Diferente dos outros comandos, não passa por `podeAgir()`: é uma
     * preferência de visão, não uma jogada — funciona em qualquer fase,
     * inclusive na vez da IA, pra quem só está assistindo. Reaplica a
     * câmera na hora (via `seguirCamera`), senão o efeito só apareceria na
     * próxima vez que alguma outra coisa mexesse nela.
     */
    ajustarZoom(direcao) {
      return definirZoom(estado.zoom + Math.sign(direcao) * PASSO_ZOOM);
    },

    /**
     * Zoom contínuo, para o gesto de pinça (`input.pinch.fator` em
     * input.js): `fator` é a razão entre a distância atual dos dois dedos e
     * a distância na última leitura — 1 é "não mudou", >1 afastando os
     * dedos (aproxima a câmera), <1 juntando (afasta). Mesmo resultado dos
     * passos de `-`/`=`, só que suave e proporcional ao gesto.
     */
    multiplicarZoom(fator) {
      return definirZoom(estado.zoom * fator);
    },

    /**
     * Desloca a câmera para os lados, sem mexer na minhoca nem no zoom —
     * pra ver o que tem à esquerda ou à direita sem precisar andar até lá
     * (o que gastaria o turno) nem afastar o zoom até tudo virar pontinho.
     * Como o zoom, não passa por `podeAgir()`: é visão, não jogada. O
     * grampo é só pra não deixar o desvio crescer sem limite enquanto a
     * câmera empaca contra a borda do mapa — `camera.setBounds` já cuida
     * de nunca mostrar além da borda de verdade.
     */
    panCamera(deltaMundo) {
      estado.panOffsetX = Math.max(
        -terreno.largura,
        Math.min(terreno.largura, estado.panOffsetX + deltaMundo),
      );
      seguirCamera(0);
    },

    /**
     * Mira direto num ponto do mundo, virando a minhoca para o lado certo —
     * é o que o dedo (ou o mouse) faz arrastando pelo campo. `mirar()` anda
     * de pouquinho em pouquinho porque a tecla fica segurada; aqui o ponteiro
     * já diz o ângulo inteiro de uma vez.
     *
     * Presa na corda a mira não obedece (↑/↓ ali encolhem e alongam), então
     * arrastar também não deve mexer nela.
     */
    apontarPara(x, y) {
      if (!podeAgir() || estado.corda) return;
      const w = estado.ativa;
      const dx = x - w.x;
      const dy = y - (w.y + Worm.ALTURA * 0.55); // o mesmo pivô da boca da arma
      if (Math.hypot(dx, dy) < 0.05) return; // em cima da própria minhoca: sem direção

      w.direcao = dx >= 0 ? 1 : -1;
      // O ângulo é sempre medido a partir da frente da minhoca: quem inverte
      // o lado é `direcao`, então o eixo x entra em módulo. É isso, e não um
      // `clamp`, que garante os ±90° de `mirar()`: com x nunca negativo,
      // `atan2` já devolve exatamente essa faixa.
      w.angulo = Math.atan2(dy, Math.abs(dx));
    },

    pular(tipo) {
      if (!podeAgir()) return;
      Worm.pular(estado.ativa, terreno, tipo);
    },

    trocarArma(id) {
      if (!turnos.podeAtirar || estado.carregando || estado.corda) return;
      const nova = armaPorId(id);
      if (municaoRestante(nova, estado.ativa?.equipe, estado.usos) <= 0) return;
      if (nova !== estado.arma) sfx.trocarArma();
      estado.arma = nova;
    },

    /** Percorre o arsenal com `[` `]`. Não pula para a arma oculta do cacho. */
    trocarArmaRelativa(direcao) {
      if (!turnos.podeAtirar || estado.carregando || estado.corda) return;
      let proxima = estado.arma;
      do {
        proxima = armaSeguinte(proxima, direcao);
      } while ((proxima.oculta || municaoRestante(proxima, estado.ativa?.equipe, estado.usos) <= 0) && proxima !== estado.arma);
      if (proxima !== estado.arma) sfx.trocarArma();
      estado.arma = proxima;
    },

    ajustarPavio(segundos) {
      if (!turnos.podeAtirar) return;
      estado.pavio = Math.max(1, Math.min(5, segundos));
    },

    /** Começa a carregar a força do tiro (ou dispara na hora, para quem não carrega). */
    carregar() {
      if (!turnos.podeAtirar || !estado.ativa) return;
      const arma = estado.arma;

      if (arma.acao === 'corda') {
        if (estado.corda) largarCorda();
        else lancarCorda();
        return;
      }
      if (arma.acao === 'teleporte') {
        usarTeleporte();
        return;
      }
      if (arma.acao === 'jetpack') return; // liga com impulsoJetpack(), não por aqui

      // Soltável, hitscan e ataque aéreo não têm força para acumular:
      // disparam no toque (o aéreo nem sai do cano — não tem o que carregar).
      if (arma.tipo === 'soltavel' || arma.tipo === 'hitscan' || arma.tipo === 'aereo') {
        soltar();
        return;
      }
      estado.carregando = true;
      estado.carga = 0;
      sfx.cargaIniciar();
    },

    /** Solta e dispara com a força acumulada. */
    disparar() {
      if (!estado.carregando) return;
      soltar();
    },

    /** Chamado a cada quadro em que o jogador segura o botão do jetpack. */
    impulsoJetpack(dt) {
      if (!podeAgir() || estado.arma.acao !== 'jetpack' || estado.jetpackCombustivel <= 0) return;
      const w = estado.ativa;
      const gasto = Math.min(dt, estado.jetpackCombustivel);
      estado.jetpackCombustivel -= gasto;

      if (w.estado !== 'voando') {
        w.estado = 'voando';
        w.quedaMaxima = 0;
        w.tempoNoAr = 0;
      }
      w.vy += estado.arma.empuxo * gasto;

      // Rajadas curtas, não um sopro contínuo — chamado todo quadro que o
      // botão fica segurado, então sem esta cadência viraria um zumbido.
      estado.tempoJato -= dt;
      if (estado.tempoJato <= 0) {
        estado.tempoJato = INTERVALO_JATO;
        sfx.jetpack(panDe(w.x));
      }
    },
  };

  function podeAgir() {
    return turnos.podeControlar && estado.ativa?.vivo && !estado.fimDeJogo;
  }

  /** Dispara a corda na direção da mira. Se não achar onde prender, avisa e não gasta nada. */
  function lancarCorda() {
    const w = estado.ativa;
    const arma = estado.arma;
    const boca = Worm.bocaDaArma(w, 0.3);
    const alcance = 60; // bem além do comprimento máximo — quem decide onde prende é o raio
    const alvoX = boca.x + Math.cos(w.angulo) * w.direcao * alcance;
    const alvoY = boca.y + Math.sin(w.angulo) * alcance;

    const nova = Rope.lancar(
      { x: w.x, y: w.y, vx: w.vx, vy: w.vy },
      alvoX, alvoY,
      (x0, y0, x1, y1) => terreno.raio(x0, y0, x1, y1),
    );

    if (!nova) {
      anunciar('Sem onde prender.', 1);
      return;
    }

    nova.limiteMin = arma.comprimentoMin;
    nova.limiteMax = arma.comprimentoMax;
    nova.L = Math.max(nova.limiteMin, Math.min(nova.limiteMax, nova.L));
    estado.corda = nova;
    w.estado = 'corda';
    sfx.corda(panDe(w.x));
  }

  /** Larga a corda: a minhoca sai voando com a velocidade que tinha. */
  function largarCorda() {
    if (!estado.corda) return;
    const livre = Rope.soltar(estado.corda);
    const w = estado.ativa;
    w.x = livre.x;
    w.y = livre.y;
    w.vx = livre.vx;
    w.vy = livre.vy;
    w.estado = 'voando';
    estado.corda = null;
  }

  /** Some no lugar e aparece onde a mira aponta, se houver espaço. */
  function usarTeleporte() {
    const w = estado.ativa;
    const alcance = estado.arma.alcanceMax;
    const destX = w.x + Math.cos(w.angulo) * w.direcao * alcance;
    const destY = w.y + Math.sin(w.angulo) * alcance;

    // A cápsula inteira, não só o pé: `terreno.solidoEm` testa UM ponto, e
    // com ele bastava o chão do destino estar livre para a minhoca aparecer
    // com a cabeça (ou um flanco) dentro da pedra — de onde nunca mais saía,
    // presa em 'voando' sem conseguir se mexer. `Worm.colide` é a mesma
    // sonda de 5 pontos que o resto do movimento usa.
    if (Worm.colide(terreno, destX, destY)) {
      anunciar('Sem espaço para aparecer ali.', 1);
      return;
    }

    w.x = destX;
    w.y = destY;
    w.vx = 0;
    w.vy = 0;
    w.estado = 'voando';
    w.quedaMaxima = 0;
    sfx.teleporte(panDe(w.x));
  }

  function soltar() {
    const w = estado.ativa;
    if (!w || !turnos.podeAtirar) return;
    const arma = estado.arma;

    estado.carregando = false;
    sfx.cargaParar();

    if (municaoRestante(arma, w.equipe, estado.usos) <= 0) { estado.carga = 0; return; }
    if (Number.isFinite(arma.municao)) {
      const chave = `${w.equipe}:${arma.id}`;
      estado.usos[chave] = (estado.usos[chave] ?? 0) + 1;
    }

    if (arma.tipo === 'hitscan') {
      disparoHitscan(w, arma);
    } else if (arma.tipo === 'aereo') {
      chamarAtaqueAereo(w, arma);
    } else if (arma.tipo === 'dirigivel' && arma.modo === 'andar') {
      lancarOvelha(w, arma);
    } else {
      const boca = Worm.bocaDaArma(w);
      const carga = Math.max(0.12, estado.carga);
      const solta = arma.tipo === 'soltavel';

      estado.projeteis.push(createProjectile({
        arma,
        x: solta ? w.x + w.direcao * 0.35 : boca.x,
        y: solta ? w.y + 0.25 : boca.y,
        vx: solta ? 0 : Math.cos(w.angulo) * w.direcao * arma.velocidadeMax * carga,
        vy: solta ? 0 : Math.sin(w.angulo) * arma.velocidadeMax * carga,
        dono: w,
        pavio: arma.tipo === 'granada' ? estado.pavio : arma.pavio,
      }));
      if (!solta) sfx.disparo(panDe(boca.x));
    }

    estado.carga = 0;
    turnos.disparou(arma);
  }

  /**
   * Escopeta e sniper: sem tempo de voo, resolvidos no mesmo quadro do
   * disparo. O terreno já sabe achar o primeiro ponto sólido no caminho
   * (`terreno.raio`); falta só testar as minhocas no meio do caminho, porque
   * a máscara não sabe nada sobre corpos.
   */
  function disparoHitscan(w, arma) {
    const boca = Worm.bocaDaArma(w, 0.4);
    const alcance = arma.alcanceMax ?? 40;

    for (let i = 0; i < (arma.disparos ?? 1); i += 1) {
      const desvio = arma.espalhamento ? rng.range(-arma.espalhamento, arma.espalhamento) : 0;
      const angulo = w.angulo + desvio;
      const destino = {
        x: boca.x + Math.cos(angulo) * w.direcao * alcance,
        y: boca.y + Math.sin(angulo) * alcance,
      };

      const impactoTerreno = terreno.raio(boca.x, boca.y, destino.x, destino.y);
      let melhorT = impactoTerreno ? impactoTerreno.t : 1;
      let alvo = null;

      for (const outra of todas) {
        if (!outra.vivo || outra === w) continue;
        const centro = { x: outra.x, y: outra.y + Worm.ALTURA * 0.5 };
        const t = interseccaoSegmentoCirculo(boca, destino, centro, Worm.LARGURA * 0.65);
        if (t !== null && t < melhorT) {
          melhorT = t;
          alvo = outra;
        }
      }

      const pontoFinal = {
        x: boca.x + (destino.x - boca.x) * melhorT,
        y: boca.y + (destino.y - boca.y) * melhorT,
      };

      estado.tracos.push({ x0: boca.x, y0: boca.y, x1: pontoFinal.x, y1: pontoFinal.y, vida: 0.12 });

      if (alvo) {
        alvo.vida -= arma.dano;
        alvo.piscar = 0.4;
        mostrarNumero(alvo, -arma.dano);
        const dx = alvo.x - w.x || w.direcao;
        Worm.empurrar(alvo, Math.sign(dx) * (arma.impulso ?? 0), (arma.impulso ?? 0) * 0.3);
        sfx.ai(panDe(alvo.x)); // feedback imediato de acerto, além do estampido do tiro
      }
      if (arma.furoRaio) terreno.explodir(pontoFinal.x, pontoFinal.y, arma.furoRaio);
    }

    // Escopeta e sniper têm identidade sonora própria — sem isso os dois
    // soavam igual à bazuca, apesar de serem instantâneos e bem diferentes
    // entre si (estampido curto vs. estalo seco de longo alcance).
    const pan = panDe(boca.x);
    if (arma.id === 'escopeta') sfx.escopeta(pan);
    else if (arma.id === 'sniper') sfx.sniper(pan);
    else sfx.disparo(pan);
  }

  /**
   * Ataque aéreo: não sai do cano da minhoca — a mira só decide a coluna
   * onde cai, do mesmo jeito que um hitscan decide onde bate (mesma conta
   * de `alvoX` que `disparoHitscan` usa para o alcance). `arma.bombas`
   * bombas nascem já lá em cima e caem retas — `BOMBA_AEREA.vento = false`
   * garante isso, senão metade das vezes a bomba cairia longe de onde a
   * mira mandou. Um "avião" cosmético cruza o céu na mesma direção,
   * puramente visual (nunca colide com nada — ver `atualizarAviao`).
   */
  function chamarAtaqueAereo(w, arma) {
    const boca = Worm.bocaDaArma(w, 0.4);
    const alcance = arma.alcanceMax ?? 60;
    const n = arma.bombas ?? 4;
    const passo = arma.espalhamentoBombas ?? 3;
    const margem = (passo * (n - 1)) / 2 + 1;

    // Igual à mira de um hitscan de longo alcance, mas grampeada dentro do
    // mapa com folga para a fileira inteira de bombas: sem isto, mirar perto
    // da borda jogaria a coluna (e o avião cosmético) para fora do mundo,
    // enquanto cada bomba, grampeada por si, cairia num lugar bem diferente
    // de onde o avião parecia estar voando.
    const bruto = boca.x + Math.cos(w.angulo) * w.direcao * alcance;
    const alvoX = Math.max(margem, Math.min(terreno.largura - margem, bruto));

    const inicioX = alvoX - (passo * (n - 1)) / 2;
    const alturaSpawn = terreno.altura - 1;

    for (let i = 0; i < n; i += 1) {
      estado.projeteis.push(createProjectile({
        arma: { ...BOMBA_AEREA, raio: arma.raio, dano: arma.dano, impulso: arma.impulso },
        x: inicioX + passo * i + rng.range(-0.35, 0.35),
        y: alturaSpawn,
        vx: 0,
        vy: -1,
      }));
    }

    const sentido = Math.sign(alvoX - boca.x) || w.direcao;
    estado.aviao = { x: inicioX - sentido * 10, y: alturaSpawn - 1, sentido, tempo: 0, fumaca: 0 };
    sfx.aviao(panDe(alvoX));
  }

  /**
   * A ovelha reaproveita direto as funções de movimento da minhoca: pula com
   * o mesmo impulso, anda com o mesmo degrau, cai com o mesmo dano. Não
   * precisa de física própria — só de um corpo com a forma certa e de um
   * pavio que a IA da minhoca não tem motivo para conhecer.
   */
  function lancarOvelha(w, arma) {
    const carga = Math.max(0.35, estado.carga || 0.6);
    estado.criaturas.push({
      arma,
      dono: w,
      vivo: true,
      x: w.x + w.direcao * 0.4,
      y: w.y + 0.15,
      vx: w.direcao * arma.velocidadeMax * carga,
      vy: 7 * carga,
      estado: 'voando',
      direcao: w.direcao,
      tempoNoAr: 0,
      quedaMaxima: 0,
      restoDoPasso: 0,
      pavio: arma.pavio,
      tempoVivo: 0,
    });
  }

  // ------------------------------------------------------------ update

  function update(dt) {
    estado.tempoAgua += dt;
    if (estado.tempoMensagem > 0) estado.tempoMensagem -= dt;

    // Se o turno acabou (relógio zerou) enquanto a corda estava presa, solta
    // sozinha — senão a minhoca ficaria pendurada para sempre e o turno
    // nunca teria como assentar.
    if (estado.corda && turnos.fase !== FASE.JOGANDO) largarCorda();

    if (estado.corda) {
      estado.corda = Rope.passo(estado.corda, dt, {
        raio: (x0, y0, x1, y1) => terreno.raio(x0, y0, x1, y1),
        comprimentoMin: estado.corda.limiteMin,
        comprimentoMax: estado.corda.limiteMax,
      });
      const w = estado.ativa;
      w.x = estado.corda.x;
      w.y = estado.corda.y;
      w.vx = estado.corda.vx;
      w.vy = estado.corda.vy;
    }

    for (const w of todas) {
      if (w.piscar > 0) w.piscar -= dt;
      const queda = Worm.atualizar(w, terreno, dt, ambiente());
      if (queda) {
        w.vida -= queda.dano;
        w.piscar = 0.4;
        mostrarNumero(w, -queda.dano);
        sfx.ai(panDe(w.x));
      }
      // Passou da linha d'água: some na hora, o resto resolve na fase certa.
      if (w.vivo && w.y < estado.nivelAgua - 0.6) {
        w.vy = Math.max(w.vy, -1.5);
      }
    }

    if (estado.carregando) {
      estado.carga = Math.min(1, estado.carga + dt * 1.35);
      sfx.cargaNivel(estado.carga);
      if (estado.carga >= 1) soltar();
    }

    atualizarProjeteis(dt);
    atualizarCriaturas(dt);
    atualizarCaixas(dt);
    atualizarAviao(dt);
    particles.update(dt);

    estado.clarao = Math.max(0, estado.clarao - dt * 4);
    for (let i = estado.ondas.length - 1; i >= 0; i -= 1) {
      estado.ondas[i].tempo += dt;
      if (estado.ondas[i].tempo > DURACAO_ONDA) estado.ondas.splice(i, 1);
    }

    for (let i = estado.numeros.length - 1; i >= 0; i -= 1) {
      const n = estado.numeros[i];
      n.tempo += dt;
      n.y += dt * (n.tempo < 0.3 ? 2.2 : 0.6); // salta rápido e depois flutua devagar
      if (n.tempo > DURACAO_NUMERO) estado.numeros.splice(i, 1);
    }

    for (let i = estado.tracos.length - 1; i >= 0; i -= 1) {
      estado.tracos[i].vida -= dt;
      if (estado.tracos[i].vida <= 0) estado.tracos.splice(i, 1);
    }

    // Uma mina armada em outro turno (ou qualquer perigo persistente) pode
    // matar alguém enquanto o jogador da vez ainda não atirou nada — e
    // `resolverConsequencias()` só roda de novo em RESOLVENDO, que só chega
    // depois de um disparo de verdade. Sem isto, essa morte ficaria com
    // vida negativa mas `vivo` ainda true, parada em pé, por até os 45 s
    // inteiros do turno. Só durante JOGANDO: nas outras fases o disparo do
    // próprio jogador já vai levar a uma RESOLVENDO em poucos segundos.
    //
    // E se algo morreu, força o fim do turno na hora — sem isso a morte
    // fica correta (`vivo=false`), mas o jogo só checa vitória/derrota
    // dentro de RESOLVENDO, que nunca é alcançado enquanto ninguém dispara;
    // as duas últimas equipes podiam se eliminar mutuamente e a partida
    // continuar rodando, sem declarar fim, até o relógio do turno zerar.
    if (turnos.fase === FASE.JOGANDO && resolverConsequencias()) {
      turnos.forcarFimDeTurno();
    }

    const relogioAntes = turnos.relogio;
    turnos.update(dt, contexto());
    // Tique nos últimos 5 s do turno — só enquanto dá pra agir, e um por segundo inteiro.
    if (turnos.fase === FASE.JOGANDO && turnos.relogio <= 5 && turnos.relogio > 0 &&
        Math.ceil(turnos.relogio) < Math.ceil(relogioAntes)) {
      sfx.relogio(Math.ceil(turnos.relogio));
    }
    seguirCamera(dt);
    camera.update(dt);
  }

  function atualizarProjeteis(dt) {
    for (let i = estado.projeteis.length - 1; i >= 0; i -= 1) {
      const p = estado.projeteis[i];
      const antes = Math.hypot(p.vx, p.vy);
      const pavioAntes = p.pavio;
      const r = atualizarProjetil(p, terreno, dt, ambiente());

      // A mina não explode ao tocar — só quando algo vivo chega perto, e só
      // depois do atraso de armar (senão explode em quem acabou de largá-la).
      // Um bipe avisa esse instante exato: sem som o "arma sozinha" da mina
      // é mudo, e ninguém sabe quando ela passou a valer.
      if (p.arma.proximidade && !p.armada && p.tempoVivo > (p.arma.atraso ?? 0)) {
        p.armada = true;
        sfx.minaArma(panDe(p.x));
      }

      let explodiu = r === 'explodir';
      if (!explodiu && p.armada) {
        for (const w of todas) {
          if (!w.vivo) continue;
          if (Math.hypot(w.x - p.x, w.y - p.y) < p.arma.proximidade) {
            explodiu = true;
            break;
          }
        }
      }

      // Quem "explode ao encostar em qualquer coisa" (bazuca, morteiro,
      // míssil) só testava contato com o TERRENO — uma minhoca no ar não é
      // terreno, e sem gravidade o míssil atravessaria um alvo elevado para
      // sempre. Aqui o corpo de uma minhoca também conta como "qualquer coisa".
      if (!explodiu && !p.arma.pavio && !p.arma.assentaSemExplodir) {
        for (const w of todas) {
          if (!w.vivo || w === p.dono) continue;
          const centro = { x: w.x, y: w.y + Worm.ALTURA * 0.5 };
          if (Math.hypot(p.x - centro.x, p.y - centro.y) < Worm.LARGURA * 0.6) {
            explodiu = true;
            break;
          }
        }
      }

      // Rastro de fumaça do foguete (e do míssil guiado, que usa o mesmo desenho).
      p.fumaca -= dt;
      const ehFoguete = p.arma.tipo === 'projetil' || (p.arma.tipo === 'dirigivel' && p.arma.modo === 'reto');
      if (ehFoguete && p.fumaca <= 0) {
        p.fumaca = 0.02;
        particles.spawn({
          x: p.x,
          y: p.y,
          vx: rng.range(-0.3, 0.3),
          vy: rng.range(0, 0.6),
          life: rng.range(0.4, 0.9),
          size: rng.range(0.08, 0.2),
          color: 'rgba(220, 220, 220, 0.5)',
          gravity: -0.8,
          drag: 1.8,
        });
      }
      if (antes > 2 && Math.hypot(p.vx, p.vy) < antes * 0.7 && p.arma.pavio) sfx.quique(panDe(p.x));

      // Tique do pavio a cada segundo inteiro que passa — o mesmo instante
      // em que o desenho já pisca mais rápido (ver `desenharProjetil`),
      // agora também em som. Não toca junto com a explosão: se o pavio
      // zerou neste quadro, `explodiu` (por `r === 'explodir'`) já é `true`.
      if (!explodiu && p.arma.pavio && pavioAntes > 0 && Math.ceil(p.pavio) < Math.ceil(pavioAntes)) {
        sfx.pavio(Math.ceil(p.pavio), panDe(p.x));
      }

      // Caiu na água: apaga sem explodir.
      if (p.y < estado.nivelAgua) {
        respingar(p.x, estado.nivelAgua);
        sfx.respingo(panDe(p.x));
        estado.projeteis.splice(i, 1);
        continue;
      }

      // A viga não explode nem espera gatilho: assentou, vira terreno.
      if (p.arma.construir && p.apoiado) {
        const { largura, altura } = p.arma.construir;
        terreno.construir(p.x, p.y, largura, altura);
        camera.addShake(0.12);
        sfx.quique(panDe(p.x));
        estado.projeteis.splice(i, 1);
        continue;
      }

      if (explodiu) {
        detonar(p.x, p.y, p.arma);
        estado.projeteis.splice(i, 1);
      }
    }
  }

  /**
   * A ovelha: mesma física de chão da minhoca (Worm.atualizar/andar), sem
   * jogador nenhum segurando a tecla — anda sozinha até o pavio acabar ou
   * até chegar perto de alguém vivo.
   */
  function atualizarCriaturas(dt) {
    for (let i = estado.criaturas.length - 1; i >= 0; i -= 1) {
      const c = estado.criaturas[i];
      Worm.atualizar(c, terreno, dt, ambiente());
      if (c.estado !== 'voando') Worm.andar(c, terreno, c.direcao, dt);

      c.tempoVivo = (c.tempoVivo ?? 0) + dt;
      const pavioAntes = c.pavio;
      c.pavio -= dt;
      if (c.pavio > 0 && Math.ceil(c.pavio) < Math.ceil(pavioAntes)) sfx.pavio(Math.ceil(c.pavio), panDe(c.x));

      let explodiu = c.pavio <= 0;
      if (!explodiu && c.arma.proximidade && c.tempoVivo > 0.5) {
        for (const w of todas) {
          if (!w.vivo) continue;
          if (Math.hypot(w.x - c.x, w.y - (c.y + Worm.ALTURA * 0.5)) < c.arma.proximidade) {
            explodiu = true;
            break;
          }
        }
      }

      if (c.y < estado.nivelAgua) {
        respingar(c.x, estado.nivelAgua);
        sfx.respingo(panDe(c.x));
        estado.criaturas.splice(i, 1);
        continue;
      }
      if (explodiu) {
        detonar(c.x, c.y + Worm.ALTURA * 0.3, c.arma);
        estado.criaturas.splice(i, 1);
      }
    }
  }

  /**
   * O "avião" do ataque aéreo: puramente cosmético — nunca colide com nada
   * e não bloqueia o turno (quem faz isso são as bombas, em `estado.projeteis`,
   * como qualquer outro projétil). Cruza a tela reto e some sozinho depois
   * de `DURACAO_AVIAO`, deixando um rastro de fumaça leve pelo caminho.
   */
  function atualizarAviao(dt) {
    const a = estado.aviao;
    if (!a) return;

    a.tempo += dt;
    a.x += a.sentido * VELOCIDADE_AVIAO * dt;

    a.fumaca -= dt;
    if (a.fumaca <= 0) {
      a.fumaca = 0.05;
      particles.spawn({
        x: a.x - a.sentido * 0.9,
        y: a.y,
        vx: rng.range(-0.15, 0.15),
        vy: rng.range(-0.1, 0.25),
        life: rng.range(0.5, 1),
        size: rng.range(0.07, 0.16),
        color: 'rgba(214, 214, 214, 0.4)',
        gravity: -0.4,
        drag: 1.2,
      });
    }

    if (a.tempo > DURACAO_AVIAO) estado.aviao = null;
  }

  /**
   * Grampeia, arredonda a 2 casas (soma e multiplicação em ponto flutuante
   * derivam — 0,5 vira 0,5000000000000001 — e aí nem o clamp exato no piso
   * nem uma comparação futura contra 0,5 batem certo) e, se mudou de
   * verdade, reaplica a câmera na hora. Usado por `ajustarZoom` (passo) e
   * `multiplicarZoom` (contínuo, pinça).
   */
  function definirZoom(bruto) {
    const zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(bruto * 100) / 100));
    if (zoom === estado.zoom) return null;
    estado.zoom = zoom;
    seguirCamera(0);
    return zoom;
  }

  function seguirCamera(dt) {
    if (estado.criaturas.length > 0) {
      const alvo = estado.criaturas[0];
      camera.lookAt(alvo.x, alvo.y + 1, 22 * estado.zoom);
      return;
    }
    // Uma mina já assentada não puxa mais a câmera: ela fica no mapa como
    // uma armadilha silenciosa, e o jogo segue acompanhando quem está jogando.
    const emVoo = estado.projeteis.filter(bloqueiaTurno);
    if (emVoo.length > 0) {
      // Segue o projétil mais alto — é o que o jogador está acompanhando.
      const alvo = emVoo.reduce((a, b) => (b.y > a.y ? b : a));
      camera.lookAt(alvo.x, alvo.y, 24 * estado.zoom);
      return;
    }
    // Só este caso (parado, decidindo o tiro) obedece o passeio manual da
    // câmera — em voo ou com a ovelha andando, a câmera volta a seguir a
    // ação de verdade, ignorando qualquer desvio que tenha sobrado.
    if (estado.ativa?.vivo) {
      camera.lookAt(estado.ativa.x + estado.panOffsetX, estado.ativa.y + 1.2, 26 * estado.zoom);
    }
  }

  // ------------------------------------------------------------ desenho

  function desenhar(ctx) {
    desenharCeu(ctx);
    desenharAviao(ctx);
    terreno.repintar(); // dentro do orçamento de pixels do quadro (ver terrain.js)
    terreno.desenhar(ctx, camera);
    desenharAgua(ctx);

    // Antes das minhocas: a caixa nunca cobre a placa de nome nem a seta da vez.
    for (const c of estado.caixas) desenharCaixa(ctx, c);

    for (const time of times) {
      for (const w of time.minhocas) {
        Worm.desenharMinhoca(ctx, w, camera, {
          ativa: w === estado.ativa && turnos.podeControlar,
          cores: time.cores,
        });
      }
    }

    for (const c of estado.criaturas) desenharOvelha(ctx, c, camera);

    if (estado.corda) desenharCorda(ctx);
    else if (podeAgir() && estado.ativa) desenharMira(ctx);

    particles.draw(ctx, camera);

    for (const p of estado.projeteis) desenharProjetil(ctx, p, camera);
    for (const t of estado.tracos) desenharTraco(ctx, t, camera);
    for (const o of estado.ondas) desenharOnda(ctx, o);
    for (const n of estado.numeros) desenharNumero(ctx, n);

    if (estado.clarao > 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(255, 196, 120, ${estado.clarao * 0.35})`;
      ctx.fillRect(0, 0, camera.width, camera.height);
      ctx.restore();
    }
  }

  /** Anel da onda de choque: abre rápido (desacelerando) e some. */
  function desenharOnda(ctx, o) {
    const k = o.tempo / DURACAO_ONDA;
    const r = o.raioMax * (1 - (1 - k) * (1 - k)) * camera.scale;
    const p = camera.toScreen(o.x, o.y);
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - k) * 0.7;
    ctx.strokeStyle = '#fff4dc';
    ctx.lineWidth = Math.max(1.5, camera.scale * 0.18 * (1 - k));
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(1, r), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function desenharNumero(ctx, n) {
    const p = camera.toScreen(n.x, n.y);
    const tamanho = Math.round(Math.max(15, Math.min(30, camera.scale * 0.9)));
    // Um "pulo" de escala ao nascer, e some nos últimos 0,5 s.
    const escala = n.tempo < 0.15 ? 0.6 + (n.tempo / 0.15) * 0.6 : n.tempo < 0.3 ? 1.2 - ((n.tempo - 0.15) / 0.15) * 0.2 : 1;
    const alfa = Math.max(0, Math.min(1, (DURACAO_NUMERO - n.tempo) / 0.5));
    const texto = n.valor > 0 ? `+${n.valor}` : String(n.valor);

    ctx.save();
    ctx.globalAlpha = alfa;
    ctx.font = `800 ${Math.round(tamanho * escala)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(3, tamanho * 0.18);
    ctx.strokeStyle = 'rgba(12, 18, 28, 0.85)';
    ctx.strokeText(texto, p.x, p.y);
    ctx.fillStyle = n.valor > 0 ? '#7ee06a' : '#ff5a4a';
    ctx.fillText(texto, p.x, p.y);
    ctx.restore();
  }

  /** O avião do ataque aéreo: uma silhueta simples, virada pro lado que voa. */
  function desenharAviao(ctx) {
    const a = estado.aviao;
    if (!a) return;
    const s = camera.toScreen(a.x, a.y);
    const e = Math.max(10, camera.scale * 1.1);

    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.scale(a.sentido, 1);

    ctx.fillStyle = '#454c54';
    ctx.beginPath();
    ctx.moveTo(e * 0.95, 0);
    ctx.lineTo(-e * 0.55, -e * 0.16);
    ctx.lineTo(-e * 0.95, 0);
    ctx.lineTo(-e * 0.55, e * 0.16);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(-e * 0.05, -e * 0.03);
    ctx.lineTo(-e * 0.4, -e * 0.55);
    ctx.lineTo(-e * 0.55, -e * 0.5);
    ctx.lineTo(-e * 0.15, e * 0.05);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  /** Caixa branca com cruz vermelha; com o paraquedas, uma cúpula listrada em cima. */
  function desenharCaixa(ctx, c) {
    const e = camera.scale;
    const l = Caixa.LADO * e;
    const base = camera.toScreen(c.x, c.y);
    const x = base.x - l / 2;
    const y = base.y - l;

    ctx.save();
    if (c.paraquedas) {
      const balanco = Math.sin(c.tempo * 2.2) * 0.12;
      const topo = camera.toScreen(c.x, c.y + Caixa.LADO + 1.1);
      const r = l * 1.25;
      ctx.translate(base.x, y);
      ctx.rotate(balanco);
      ctx.translate(-base.x, -y);
      ctx.strokeStyle = 'rgba(240, 240, 240, 0.8)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(base.x - r, topo.y);
      ctx.moveTo(x + l, y);
      ctx.lineTo(base.x + r, topo.y);
      ctx.moveTo(base.x, y);
      ctx.lineTo(base.x, topo.y);
      ctx.stroke();
      for (let k = 0; k < 4; k += 1) {
        ctx.fillStyle = k % 2 ? '#f4f1e8' : '#e2453c';
        ctx.beginPath();
        ctx.moveTo(base.x, topo.y);
        ctx.arc(base.x, topo.y, r, Math.PI + (k * Math.PI) / 4, Math.PI + ((k + 1) * Math.PI) / 4);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.fillStyle = '#f4f1e8';
    ctx.strokeStyle = '#8a8272';
    ctx.lineWidth = Math.max(1, e * 0.04);
    ctx.fillRect(x, y, l, l);
    ctx.strokeRect(x, y, l, l);
    ctx.fillStyle = '#e2453c';
    const b = l * 0.22;
    ctx.fillRect(base.x - b / 2, y + l * 0.15, b, l * 0.7);
    ctx.fillRect(x + l * 0.15, y + l / 2 - b / 2, l * 0.7, b);
    ctx.restore();
  }

  /** A ovelha: uma minhoca branca e felpuda, sem arma nem barra de vida. */
  function desenharOvelha(ctx, c, camera) {
    const p = camera.toScreen(c.x, c.y);
    const e = camera.scale;
    const r = e * Worm.LARGURA * 0.5;

    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.2)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, r * 1.1, r * 0.3, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f4f1e8';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y - r * 1.1, r * 1.15, r * 1.0, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#2a2a2a';
    ctx.beginPath();
    ctx.ellipse(p.x + c.direcao * r * 0.9, p.y - r * 1.05, r * 0.45, r * 0.32, 0, 0, Math.PI * 2);
    ctx.fill();

    // O pavio piscando avisa quanto tempo falta.
    const aceso = Math.floor(Date.now() / (c.pavio < 1.5 ? 100 : 300)) % 2 === 0;
    ctx.fillStyle = aceso ? '#ff5e4d' : '#7a3830';
    ctx.beginPath();
    ctx.arc(p.x, p.y - r * 2, r * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** O traço luminoso de um tiro instantâneo, sumindo em poucos quadros. */
  function desenharTraco(ctx, t, camera) {
    const a = camera.toScreen(t.x0, t.y0);
    const b = camera.toScreen(t.x1, t.y1);
    ctx.save();
    ctx.globalAlpha = Math.max(0, t.vida / 0.12);
    ctx.strokeStyle = '#fff6c9';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  function desenharCeu(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, camera.height);
    g.addColorStop(0, '#1d3c63');
    g.addColorStop(0.55, '#4d7ea8');
    g.addColorStop(1, '#9dbfc9');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, camera.width, camera.height);

    // Nuvens em parallax: cada uma é um punhado de bolhas sobrepostas, porque
    // uma elipse sozinha lê como mancha de interface, não como nuvem.
    for (let i = 0; i < 10; i += 1) {
      const base = (i * 31.7) % terreno.largura;
      const camadaY = terreno.altura * (0.74 + (i % 3) * 0.08);
      const fator = 0.2 + (i % 3) * 0.14;   // camadas mais distantes andam menos
      const x = base - camera.x * fator + camera.x;
      const centro = camera.toScreen(x, camadaY);
      if (centro.x < -300 || centro.x > camera.width + 300) continue;

      const escala = camera.scale * (1.1 + (i % 4) * 0.3);
      ctx.fillStyle = `rgba(255, 255, 255, ${0.1 + (i % 3) * 0.035})`;
      ctx.beginPath();
      for (const [dx, dy, r] of BOLHAS_DE_NUVEM) {
        ctx.ellipse(centro.x + dx * escala, centro.y + dy * escala, r * escala, r * escala * 0.62, 0, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  function desenharAgua(ctx) {
    const topo = camera.toScreen(0, estado.nivelAgua).y;
    if (topo > camera.height) return;

    const g = ctx.createLinearGradient(0, topo, 0, camera.height);
    g.addColorStop(0, 'rgba(64, 150, 196, 0.62)');
    g.addColorStop(1, 'rgba(16, 52, 92, 0.92)');
    ctx.fillStyle = g;

    ctx.beginPath();
    ctx.moveTo(0, camera.height);
    ctx.lineTo(0, topo);
    // Duas senoides somadas dão uma ondulação que não parece um metrônomo.
    for (let x = 0; x <= camera.width; x += 8) {
      const onda =
        Math.sin(x * 0.018 + estado.tempoAgua * 1.6) * 3 +
        Math.sin(x * 0.007 - estado.tempoAgua * 0.9) * 5;
      ctx.lineTo(x, topo + onda);
    }
    ctx.lineTo(camera.width, camera.height);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(226, 245, 255, 0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let x = 0; x <= camera.width; x += 8) {
      const onda =
        Math.sin(x * 0.018 + estado.tempoAgua * 1.6) * 3 +
        Math.sin(x * 0.007 - estado.tempoAgua * 0.9) * 5;
      if (x === 0) ctx.moveTo(x, topo + onda);
      else ctx.lineTo(x, topo + onda);
    }
    ctx.stroke();
  }

  /** A corda: uma linha por cima de cada pivô empilhado, até a minhoca. */
  function desenharCorda(ctx) {
    const c = estado.corda;
    const w = estado.ativa;
    if (!c || !w) return;

    ctx.save();
    ctx.strokeStyle = '#e8d9a0';
    ctx.lineWidth = 2;
    ctx.beginPath();

    const primeiro = camera.toScreen(c.pivos[0].x, c.pivos[0].y);
    ctx.moveTo(primeiro.x, primeiro.y);
    for (let i = 1; i < c.pivos.length; i += 1) {
      const p = camera.toScreen(c.pivos[i].x, c.pivos[i].y);
      ctx.lineTo(p.x, p.y);
    }
    const ponta = camera.toScreen(w.x, w.y + Worm.ALTURA * 0.5);
    ctx.lineTo(ponta.x, ponta.y);
    ctx.stroke();

    // Um pino em cada pivô, para ficar claro onde a corda pegou.
    ctx.fillStyle = '#e8d9a0';
    for (const p of c.pivos) {
      const s = camera.toScreen(p.x, p.y);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /**
   * Mira: uma cruz na direção apontada e a barra de força carregando.
   * De propósito NÃO existe linha de trajetória — adivinhar o arco é o jogo.
   */
  function desenharMira(ctx) {
    const w = estado.ativa;
    if (!estado.arma.miravel) return;

    const boca = Worm.bocaDaArma(w, 0);
    const alcance = 2.6;
    const alvoX = boca.x + Math.cos(w.angulo) * w.direcao * alcance;
    const alvoY = boca.y + Math.sin(w.angulo) * alcance;
    const origem = camera.toScreen(boca.x, boca.y);
    const ponta = camera.toScreen(alvoX, alvoY);

    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(origem.x, origem.y);
    ctx.lineTo(ponta.x, ponta.y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = '#ffd24a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ponta.x, ponta.y, 7, 0, Math.PI * 2);
    ctx.moveTo(ponta.x - 11, ponta.y);
    ctx.lineTo(ponta.x - 3, ponta.y);
    ctx.moveTo(ponta.x + 3, ponta.y);
    ctx.lineTo(ponta.x + 11, ponta.y);
    ctx.stroke();

    if (estado.carregando) {
      const largura = camera.scale * 1.8;
      const altura = 7;
      const x = origem.x - largura / 2;
      const y = camera.toScreen(w.x, w.y + Worm.ALTURA + 1.4).y;
      ctx.fillStyle = 'rgba(9, 16, 26, 0.6)';
      ctx.fillRect(x - 1, y - 1, largura + 2, altura + 2);
      const cor = estado.carga < 0.45 ? '#7bc65f' : estado.carga < 0.8 ? '#ffd24a' : '#e2453c';
      ctx.fillStyle = cor;
      ctx.fillRect(x, y, largura * estado.carga, altura);
    }

    ctx.restore();
  }

  return {
    estado,
    turnos,
    terreno,
    comandos,
    times,
    todas,
    // Exposto para `ai.js`: os adversários de IA usam a mesma semente, então
    // uma partida com semente fixa joga sempre a mesma partida, IA incluída.
    rng,
    update,
    desenhar,
    get FASE() {
      return FASE;
    },
    get fase() {
      return turnos.fase;
    },
    get relogio() {
      return turnos.relogio;
    },
    get fimDeJogo() {
      return estado.fimDeJogo;
    },
  };
}

/**
 * Escolhe pontos de nascimento espalhados: pega o candidato mais distante de
 * todos os já escolhidos, para nenhuma equipe começar encurralada num canto.
 */
function escolherNascimentos(candidatos, quantos, rng) {
  if (candidatos.length === 0) return [];
  const restantes = [...candidatos];
  const escolhidos = [restantes.splice(rng.int(0, restantes.length), 1)[0]];

  while (escolhidos.length < quantos && restantes.length > 0) {
    let melhor = 0;
    let melhorDistancia = -1;
    for (let i = 0; i < restantes.length; i += 1) {
      let perto = Infinity;
      for (const e of escolhidos) {
        perto = Math.min(perto, Math.abs(restantes[i].x - e.x));
      }
      if (perto > melhorDistancia) {
        melhorDistancia = perto;
        melhor = i;
      }
    }
    escolhidos.push(restantes.splice(melhor, 1)[0]);
  }

  // Alterna a ordem para as equipes ficarem intercaladas no mapa.
  return rng.shuffle(escolhidos);
}
