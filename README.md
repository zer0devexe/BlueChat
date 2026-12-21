![BlueChat · Agentes en tu navegador y tu móvil](docs/screenshots/bluechat-banner.png)

BlueChat reúne Claude Code, Codex y Gemini CLI en un servidor que puedes alojar en tu PC o VPS. Accede a las mismas conversaciones desde la web y el móvil.

![BlueChat en el navegador y en una pantalla móvil](docs/screenshots/bluechat-demo.png)

[BlueChat v2.13.0](https://github.com/zer0devexe/BlueChat/releases/tag/v2.13.0)

## Empezar

Necesitas Node.js 22 o superior y pnpm.

```bash
pnpm install
cp .env.example .env
```

Configura `BLUECHAT_USER` y `BLUECHAT_PASSWORD` en `.env`, ejecuta `pnpm start` y abre `http://localhost:5050`. Las opciones del servidor están en [.env.example](.env.example).

Como administrador, abre **Cuenta → Clave y modo** para instalar o actualizar los CLI. El panel muestra el comando para iniciar sesión en el servidor y permite comprobar la conexión.

## Cola de mensajes

Mientras Blue trabaja puedes seguir escribiendo: el mensaje queda en una cola encima del cuadro de texto y se envía solo cuando termina la tarea. **Enviar ya** detiene lo que está haciendo y le manda ese mensaje al momento; también puedes editar o quitar cada mensaje de la cola.

## En el móvil

Puedes instalar la web desde el menú del navegador o conectar la app de Android a la dirección de tu servidor. Con **BlueChat Connect** puedes vincular el móvil por QR e iniciar sesión con Google. Para activarlo, configura el origen HTTPS y el cliente OAuth en [.env.example](.env.example).

[Licencia MIT](LICENSE)
