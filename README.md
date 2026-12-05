# Site de download – Metrópole RP

Site em Node.js (Express). Sem limite de tamanho de APK: o envio é feito em pedaços de 8 MB pelo painel /admin.

## Subir no Railway

1. Coloque esta pasta num repositório do GitHub.
2. No Railway: New Project > Deploy from GitHub repo.
3. Em Variables, crie:
   - ADMIN_PASSWORD = sua senha do painel
4. Crie um Volume (botão direito no canvas > Volume) e monte em /data.
   Sem o volume, o APK some a cada novo deploy.
   (Opcional) crie DATA_DIR = /data. Se não criar, o site usa o caminho do volume automaticamente.
5. Em Settings > Networking, clique em Generate Domain.

## Usar

- Site: https://seu-dominio.up.railway.app
- Painel: https://seu-dominio.up.railway.app/admin
  Entre com a senha, escolha o APK, escreva a versão e toque em Enviar APK.

## Rodar local

    npm install
    ADMIN_PASSWORD=teste npm start
