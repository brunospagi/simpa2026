/*
  Certificados do SIMPA: emissão e validação.

  Não há servidor nem banco de dados: a lista oficial de quem apresentou é a
  própria planilha do evento (a mesma que monta a programação e os anais).

  - Cada trabalho apresentado tem um código fixo, calculado a partir do ano,
    do autor e do título (SHA-256, 8 caracteres). Ex.: 2026-AB12-CD34.
  - Emitir: a pessoa busca o nome, escolhe o trabalho e o certificado é
    desenhado na tela, com o código e um QR code que aponta para esta página.
  - Validar: esta página com ?c=CÓDIGO recalcula os códigos de todos os
    trabalhos da planilha. Se algum bate, o certificado é autêntico e aparece
    de novo, com os dados oficiais.

  Um certificado falso não tem código que bata, e quem altera o PDF não muda o
  que a página de validação mostra. Atenção: mudar o nome do autor ou o título
  na planilha muda o código (maiúsculas, acentos e pontuação não contam).
*/
(function () {
  "use strict";

  var CFG = window.SIMPA_CONFIG || {};
  var PADRAO = window.SIMPA_2026 || {};
  var CACHE_KEY = "simpa-planilha-v2";   // mesma leitura salva pela página principal

  // Textos do certificado. Ajuste aqui se a organização pedir outra redação.
  var TEXTO = {
    evento: "Simpósio de Administração do PPGA-UTFPR",
    disciplina: "Escrita Acadêmica Eficiente e Eficaz",
    programa: "Programa de Pós-Graduação em Administração (PPGA) da Universidade Tecnológica Federal do Paraná (UTFPR)",
    local: "na UTFPR, Câmpus Curitiba",
    assinaturas: [
      { nome: "Prof. Dr. Alexandre Reis Graeml", cargo: "PPGA-UTFPR" },
      { nome: "Prof. Dr. Jurandir Peinado", cargo: "PPGA-UTFPR" }
    ],
    rodapeAssinaturas: "Coordenação do SIMPA"
  };

  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "text") n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  function norm(s) { return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }
  // Para o código: só letras e números, sem acento, minúsculas
  function chave(s) { return norm(s).replace(/[^a-z0-9]/g, ""); }

  // ---------------------------------------------------------------- código
  var B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";   // base32 de Crockford (sem I, L, O, U)
  async function codigo(ano, autor, titulo) {
    var bytes = new TextEncoder().encode("simpa|" + ano + "|" + chave(autor) + "|" + chave(titulo));
    var h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    var bits = 0, val = 0, out = "";
    for (var i = 0; out.length < 8; i++) {
      val = (val << 8) | h[i]; bits += 8;
      while (bits >= 5 && out.length < 8) { bits -= 5; out += B32[(val >> bits) & 31]; }
    }
    return ano + "-" + out.slice(0, 4) + "-" + out.slice(4);
  }
  // Aceita o código digitado de qualquer jeito: minúsculas, sem traços, O no lugar de 0...
  function limparCodigo(s) {
    var c = String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
    var m = /^(\d{4})([0-9A-Z]{8})$/.exec(c);
    return m ? m[1] + "-" + m[2].slice(0, 4) + "-" + m[2].slice(4) : null;
  }

  // ---------------------------------------------------------------- dados
  var registros = [];      // [{ codigo, ano, autor, titulo, remoto, data, formato }]
  var origem = null;       // "cache" | "copia" | "planilha"

  function hojeISO() {
    return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  }
  // Data do evento como está na planilha: a da aba do ano (cabeçalho) ou a da
  // Configuracao_<ano>. Sem nenhuma, o certificado diz só o ano.
  function dataDaEdicao(ed, atual) {
    if (ed.data) return ed.data;
    if (atual && ed.ano === atual.ano && atual.data) return atual.data;
    if (PADRAO.ano === ed.ano && PADRAO.data) return PADRAO.data;
    return null;
  }
  // Só emite depois que a edição aconteceu
  function jaAconteceu(ed, data) {
    if (data) return data <= hojeISO();
    return ed.ano < new Date().getFullYear();
  }

  async function montarRegistros(d) {
    var edicoes = [d.atual].concat(d.historico || []), lista = [], vistos = {};
    for (var e = 0; e < edicoes.length; e++) {
      var ed = edicoes[e];
      if (!ed || !ed.ano) continue;
      var data = dataDaEdicao(ed, d.atual);
      if (!jaAconteceu(ed, data)) continue;
      var formato = ed.formato || (ed.ano === PADRAO.ano ? PADRAO.formato : null);
      for (var s = 0; s < (ed.sessoes || []).length; s++) {
        var ts = ed.sessoes[s].trabalhos || [];
        for (var t = 0; t < ts.length; t++) {
          var tr = ts[t];
          if (tr.vago || !tr.autor || !tr.titulo) continue;
          var cod = await codigo(ed.ano, tr.autor, tr.titulo);
          if (vistos[cod]) continue;
          vistos[cod] = true;
          lista.push({ codigo: cod, ano: ed.ano, autor: tr.autor, titulo: tr.titulo, remoto: !!tr.remoto, data: data, formato: formato });
        }
      }
    }
    lista.sort(function (a, b) { return b.ano - a.ano || a.autor.localeCompare(b.autor, "pt-BR"); });
    return lista;
  }

  function copiaDoSite() {
    var a = JSON.parse(JSON.stringify(PADRAO));
    a.sessoes = a.sessoes || [];
    var h = JSON.parse(JSON.stringify(window.SIMPA_HISTORICO || [])).filter(function (e) { return e.ano < a.ano; });
    return { atual: a, historico: h };
  }
  function lerCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch (e) { return null; } }

  function fonte(txt, erro) {
    var f = $("cert-fonte");
    f.textContent = txt || "";
    f.classList.toggle("fonte-erro", !!erro);
  }

  // ---------------------------------------------------------------- busca
  function buscar() {
    var q = norm($("cert-busca").value).trim(), box = $("cert-resultados");
    box.textContent = "";
    if (q.length < 3) { $("cert-status").textContent = ""; return; }
    var termos = q.split(/\s+/);
    var achados = registros.filter(function (r) {
      var alvo = norm(r.autor + " " + r.titulo);
      return termos.every(function (t) { return alvo.indexOf(t) >= 0; });
    }).slice(0, 30);
    if (!achados.length) {
      var msg = origem === "planilha"
        ? "Nenhum trabalho encontrado. Confira a grafia do nome ou busque por uma palavra do título."
        : "Nenhum trabalho encontrado por enquanto. Ainda estamos consultando a lista oficial.";
      box.appendChild(el("p", { "class": "cert-vazio", text: msg }));
      $("cert-status").textContent = msg;
      return;
    }
    var ul = el("ul", { "class": "cert-lista" });
    achados.forEach(function (r) {
      ul.appendChild(el("li", null, [
        el("div", { "class": "cert-item" }, [
          el("span", { "class": "year", text: "SIMPA " + r.ano }),
          el("strong", { text: r.titulo }),
          el("span", { "class": "cert-autor", text: r.autor })
        ]),
        el("a", { "class": "btn", href: "?c=" + r.codigo, "aria-label": "Emitir certificado: " + r.titulo, text: "Emitir certificado" })
      ]));
    });
    box.appendChild(ul);
    $("cert-status").textContent = achados.length + (achados.length === 1 ? " trabalho encontrado" : " trabalhos encontrados");
  }

  // ---------------------------------------------------------------- certificado
  function dataExtenso(iso) {
    return new Date(iso + "T12:00:00-03:00").toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" });
  }
  function minuscula(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }
  function urlValidacao(cod) { return location.origin + location.pathname + "?c=" + cod; }

  // Logo do SIMPA: o "S" com a marca de inserção amarela (o mesmo do favicon)
  var LOGO = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="10" fill="#17202C"/><text x="29" y="46" font-family="Georgia, \'Times New Roman\', serif" font-size="40" font-weight="600" fill="#FFFFFF" text-anchor="middle">S</text><path d="M42 52 L50 36 L58 52" fill="none" stroke="#F3D34A" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function qrSvg(texto) {
    var qr = window.qrcode(0, "M");
    qr.addData(texto);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true, alt: "QR code de validação do certificado" });
  }

  function desenharCertificado(r) {
    var url = urlValidacao(r.codigo);
    var quando = r.data ? "em " + dataExtenso(r.data) : "em " + r.ano;
    var formato = r.formato ? ", em formato " + minuscula(r.formato).replace(/\.$/, "") : "";

    var corpo = el("p", { "class": "cert-texto" }, [
      "Certificamos que o artigo intitulado “", el("strong", { text: r.titulo }), "”, de autoria de ",
      el("strong", { text: r.autor }), ", foi apresentado",
      r.remoto ? " de forma remota" : "",
      " no ", el("strong", { text: "SIMPA " + r.ano }), " – ", el("em", { text: TEXTO.evento }),
      ", seminário de encerramento da disciplina ", el("em", { text: TEXTO.disciplina }),
      " do " + TEXTO.programa + "."
    ]);
    var corpo2 = el("p", { "class": "cert-texto", text: "O evento foi realizado " + quando + ", " + TEXTO.local + formato + "." });

    var assin = el("div", { "class": "cert-assinaturas" }, TEXTO.assinaturas.map(function (a) {
      return el("div", { "class": "cert-assinatura" }, [
        el("span", { "class": "cert-linha", "aria-hidden": "true" }),
        el("strong", { text: a.nome }),
        el("span", { text: a.cargo })
      ]);
    }));

    var logo = el("div", { "class": "cert-logo" });
    logo.innerHTML = LOGO;
    logo.appendChild(el("div", null, [
      el("span", { "class": "cert-logo-nome", text: "SIMPA " + r.ano }),
      el("span", { "class": "cert-logo-sub", text: TEXTO.evento })
    ]));

    var qr = el("div", { "class": "cert-qr" });
    qr.innerHTML = qrSvg(url);

    var cert = el("article", { "class": "certificado", "aria-label": "Certificado de " + r.autor }, [
      el("div", { "class": "cert-faixa", "aria-hidden": "true" }, [el("span"), el("span"), el("span")]),
      el("div", { "class": "cert-conteudo" }, [
        el("h1", { "class": "cert-titulo", text: "Certificado" }),
        corpo, corpo2,
        assin,
        el("p", { "class": "cert-coord", text: TEXTO.rodapeAssinaturas + " " + r.ano })
      ]),
      logo,
      el("div", { "class": "cert-validacao" }, [
        qr,
        el("div", null, [
          el("span", { "class": "cert-cod-rotulo", text: "Código de validação" }),
          el("strong", { "class": "cert-cod", text: r.codigo }),
          el("span", { "class": "cert-url", text: url.replace(/^https?:\/\//, "").replace(/\?c=.*$/, "") })
        ])
      ])
    ]);
    var moldura = $("cert-moldura");
    moldura.textContent = "";
    moldura.appendChild(cert);
    document.title = "Certificado " + r.codigo + " · SIMPA " + r.ano;
  }

  // ---------------------------------------------------------------- validação
  var codigoPedido = (function () {
    var m = /[?&]c=([^&#]+)/.exec(location.search);
    return m ? decodeURIComponent(m[1]) : null;
  })();
  var resolvido = false;

  function veredito(tipo, texto) {
    var area = $("cert-area"), box = $("cert-veredito-box");
    area.hidden = false;
    box.className = "cert-veredito " + tipo;
    $("cert-veredito").textContent = texto;
  }

  function validar(final) {
    if (!codigoPedido || resolvido) return;
    var cod = limparCodigo(codigoPedido);
    var r = cod && registros.filter(function (x) { return x.codigo === cod; })[0];
    if (r) {
      resolvido = true;
      veredito("ok", "Certificado autêntico. " + r.autor + " apresentou este artigo no SIMPA " + r.ano + ". Código " + r.codigo + ".");
      $("cert-acoes").hidden = false;
      $("cert-dica").hidden = false;
      desenharCertificado(r);
      $("cert-area").scrollIntoView({ block: "start" });
      return;
    }
    if (!final) { veredito("aguarde", "Conferindo o código na lista oficial do SIMPA…"); return; }
    resolvido = true;
    if (origem !== "planilha") {
      veredito("erro", "Não foi possível consultar a lista oficial agora. Tente de novo em alguns minutos.");
      return;
    }
    veredito("erro", cod
      ? "Código " + cod + " não encontrado. Este certificado não corresponde a nenhum trabalho apresentado no SIMPA."
      : "Código inválido. O código tem o ano e oito letras ou números, por exemplo 2026-AB12-CD34.");
  }

  // ---------------------------------------------------------------- início
  async function usar(d, de) {
    registros = await montarRegistros(d);
    origem = de;
    buscar();
    validar(de === "planilha");
  }

  $("cert-busca").addEventListener("input", buscar);
  $("form-validar").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var c = limparCodigo($("cert-codigo").value);
    if (!c) { $("cert-codigo").setCustomValidity("Código inválido"); veredito("erro", "Código inválido. O código tem o ano e oito letras ou números, por exemplo 2026-AB12-CD34."); return; }
    location.search = "?c=" + c;
  });
  $("cert-codigo").addEventListener("input", function () { this.setCustomValidity(""); });
  $("btn-imprimir").addEventListener("click", function () { window.print(); });
  $("btn-copiar").addEventListener("click", function () {
    var b = this, url = location.href;
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () {
      b.textContent = "Link copiado";
      setTimeout(function () { b.textContent = "Copiar link de validação"; }, 2500);
    }).catch(function () { window.prompt("Copie o link:", url); });
  });
  if (codigoPedido) $("cert-codigo").value = codigoPedido;

  if (!window.crypto || !crypto.subtle) {
    fonte("Este navegador não permite gerar certificados. Use uma versão recente do Chrome, Edge, Firefox ou Safari.", true);
    return;
  }

  var inicial = lerCache();
  usar(inicial || copiaDoSite(), inicial ? "cache" : "copia").then(function () {
    fonte("Consultando a lista oficial de trabalhos…");
    document.documentElement.setAttribute("data-carregando", "");
    if (!window.SIMPA_PLANILHA || !CFG.planilhaId) { fonte(""); validar(true); return; }
    return window.SIMPA_PLANILHA.carregar({ planilhaId: CFG.planilhaId, tempoLimite: CFG.tempoLimite, eventoPadrao: PADRAO })
      .then(function (d) {
        fonte("Lista oficial atualizada: " + registros.length + " trabalhos.");
        return usar(d, "planilha").then(function () {
          fonte("Lista oficial consultada agora: " + registros.length + " trabalhos com certificado disponível.");
        });
      })
      .catch(function (e) {
        if (window.console) console.warn("SIMPA: falha ao ler a planilha:", e);
        fonte("Não foi possível consultar a planilha agora. Mostrando a última lista salva.", true);
        validar(true);
      })
      .then(function () { document.documentElement.removeAttribute("data-carregando"); });
  });
})();
