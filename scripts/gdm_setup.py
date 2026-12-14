"""Opt-in system extension installer. Run via pkexec only after reviewing --plan.

No PAM or service changes, no Shell/GDM restart. --root is for fixture tests.
"""
from pathlib import Path
import argparse,base64,datetime,fcntl,grp,hashlib,json,os,pwd,re,shutil,subprocess,sys,tarfile,tempfile

SOURCE=Path(__file__).resolve().parents[1]
UUID='wallpaper-carousel-greeter@alicerce.local'

def digest(data):return hashlib.sha256(data).hexdigest()

HELPER = "/usr/lib/wallpaper-carousel/gdm_setup.py"
THEME_KEYS = {"cursor-theme", "icon-theme", "gtk-theme", "shell"}
DYNAMIC_SHELL_NAME = "Bocchi-Material"
DYNAMIC_SHELL_CSS = "/var/lib/wallpaper-carousel/theme/gnome-shell.css"


def atomic(path, content, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".wc-", delete=False) as file:
        tmp = Path(file.name)
        try:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
            tmp.chmod(mode)
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def remove_theme_copies(root, paths):
    for path in paths:
        target = root / path.lstrip("/")
        if (target.parent not in (root / "usr/share/icons", root / "usr/share/themes")
                or not re.fullmatch(r"Bocchi-GDM-[a-z0-9_]+", target.name)):
            raise RuntimeError("Local inválido para a cópia do tema")
        if target.is_dir():
            shutil.rmtree(target)


def copy_theme(source, destination, user, greeter_gid=None):
    # Read the user's files with their permissions. Only regular files and
    # directories cross into the system copy, including dereferenced aliases.
    command = ["/usr/bin/tar", "--create", "--dereference", "--hard-dereference",
               "--file=-", "--directory", str(source), "."]
    if os.geteuid() == 0:
        command = ["/usr/bin/runuser", "-u", user, "--", *command]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as process:
        with tarfile.open(fileobj=process.stdout, mode="r|") as archive:
            for member in archive:
                if member.isdir() and member.name == ".":
                    continue
                if not (member.isfile() or member.isdir()):
                    raise RuntimeError("O tema contém um tipo de arquivo incompatível")
                member = member.replace(mode=0o755 if member.isdir() else 0o644)
                archive.extract(member, destination, filter="data")
        # Drain any tar padding before waiting for the producer.
        while process.stdout.read(65536):
            pass
        if process.wait() != 0:
            raise RuntimeError("Não foi possível copiar o tema")
    if greeter_gid is None:
        destination.chmod(0o755)
    else:
        for path in (*destination.rglob("*"), destination):
            os.chown(path, 0, greeter_gid)
            path.chmod(0o750 if path.is_dir() else 0o640)


def greeter_gid():
    for name in ("gdm", "Debian-gdm"):
        try:
            return pwd.getpwnam(name).pw_gid
        except KeyError:
            # Newer GDM creates greeter users on demand but keeps a system group.
            try:
                return grp.getgrnam(name).gr_gid
            except KeyError:
                continue
    raise RuntimeError("Grupo de serviço do GDM não encontrado")


def set_appearance(root, user, payload):
    state = root / "var/lib/wallpaper-carousel-setup"
    manifest = state / "manifest.json"
    ext = root / "usr/share/gnome-shell/extensions" / UUID
    keydir = root / "etc/dconf/db/wallpaper-carousel.d"
    database = root / "etc/dconf/db/wallpaper-carousel"
    settings_file = keydir / "10-appearance"
    locks_file = keydir / "locks/10-appearance"
    shell_file = ext / "appearance.json"
    themes = payload["themes"]
    size = payload["cursor-size"]
    if not 1 <= size <= 1024 or not themes.keys() <= THEME_KEYS:
        raise RuntimeError("Preferências de aparência inválidas")

    with (state / "appearance.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        saved = json.loads(manifest.read_text())
        if saved["user"] != user:
            raise RuntimeError("Usuário diferente da instalação original")
        group = greeter_gid() if root == Path("/") else None
        for path, expected in saved["written"].items():
            target = root / path.lstrip("/")
            if not target.is_file() or digest(target.read_bytes()) != expected:
                raise RuntimeError("Arquivo alterado desde a instalação: " + path)
        previous_copies = saved.get("theme_copies", [])
        copies = {}
        before = {path: path.read_bytes() if path.exists() else None
                  for path in (settings_file, locks_file, shell_file, database, manifest)}
        written = []
        lines = ["[org/gnome/desktop/interface]", f"cursor-size={size}"]
        locks = ["/org/gnome/desktop/interface/cursor-size"]
        shell = ""
        shell_dynamic = False
        try:
            for key, selection in themes.items():
                name, source = selection["name"], selection["path"]
                if not isinstance(name, str) or any(ord(c) < 32 for c in name) or "/" in name:
                    raise RuntimeError("Nome de tema inválido")
                if key == "shell" and name == DYNAMIC_SHELL_NAME:
                    theme_dir = root / "var/lib/wallpaper-carousel/theme"
                    theme_dir.mkdir(parents=True, exist_ok=True, mode=0o755)
                    if root == Path("/"):
                        account = pwd.getpwnam(user)
                        os.chown(theme_dir, account.pw_uid, account.pw_gid)
                    shell = DYNAMIC_SHELL_CSS
                    shell_dynamic = True
                    continue
                folder = "icons" if key in ("icon-theme", "cursor-theme") else "themes"
                if source:
                    source = Path(source)
                    if not source.is_absolute() or source.name != name:
                        raise RuntimeError("Local do tema inválido")
                    system_dir = root / "usr/share" / folder
                    if source.parent != system_dir or key == "shell":
                        copy_key = (folder, source)
                        if copy_key not in copies:
                            system_dir.mkdir(parents=True, exist_ok=True)
                            target = Path(tempfile.mkdtemp(prefix="Bocchi-GDM-", dir=system_dir))
                            copies[copy_key] = target
                            copy_theme(source, target, user, group)
                        target = copies[copy_key]
                        name = target.name
                    else:
                        target = source
                    if key == "shell":
                        css = target / "gnome-shell/gnome-shell.css"
                        if not css.is_file():
                            raise RuntimeError("O tema Shell não contém gnome-shell.css")
                        shell = "/" + str(css.relative_to(root))
                if key != "shell" and name:
                    quoted = json.dumps(name, ensure_ascii=False)
                    lines.append(f"{key}={quoted}")
                    locks.append(f"/org/gnome/desktop/interface/{key}")

            with tempfile.TemporaryDirectory(dir=state) as workspace:
                staged = Path(workspace) / "keyfiles"
                shutil.copytree(keydir, staged)
                files = {
                    settings_file: ("\n".join(lines) + "\n").encode(),
                    locks_file: ("\n".join(locks) + "\n").encode(),
                    shell_file: (json.dumps({"stylesheet": shell, "dynamic": shell_dynamic}) + "\n").encode(),
                }
                for path in (settings_file, locks_file):
                    atomic(staged / path.relative_to(keydir), files[path])
                compiled = Path(workspace) / "compiled"
                subprocess.run(["/usr/bin/dconf", "compile", compiled, staged], check=True)
                files[database] = compiled.read_bytes()
                for path, content in files.items():
                    atomic(path, content)
                    written.append(path)
                    saved["written"]["/" + str(path.relative_to(root))] = digest(content)
            saved["theme_copies"] = ["/" + str(path.relative_to(root)) for path in copies.values()]
            atomic(manifest, (json.dumps(saved, indent=2) + "\n").encode(), 0o600)
        except Exception:
            for path in reversed(written):
                if before[path] is None:
                    path.unlink(missing_ok=True)
                else:
                    atomic(path, before[path])
            remove_theme_copies(root, ["/" + str(path.relative_to(root)) for path in copies.values()])
            raise
        remove_theme_copies(root, previous_copies)


def run(root, action, user):
    root = root.resolve()
    if action in ("remove", "update"):
        state = root / "var/lib/wallpaper-carousel-setup"
        with (state / "appearance.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            setup(root, action, user)
    else:
        setup(root, action, user)


def setup(root,action,user):
    root=root.resolve()
    def at(path):
        target=root/path.lstrip('/')
        if not target.resolve().is_relative_to(root):raise RuntimeError('caminho fora da raiz')
        if any(p.is_symlink() for p in [target,*target.parents] if p.is_relative_to(root)):
            raise RuntimeError('symlink recusado: '+str(target))
        return target
    profile=at('/etc/dconf/profile/gdm')
    state=at('/var/lib/wallpaper-carousel-setup')
    manifest=state/'manifest.json'
    ext=at('/usr/share/gnome-shell/extensions/'+UUID)
    data=at('/var/lib/wallpaper-carousel')
    keydir=at('/etc/dconf/db/wallpaper-carousel.d')
    database=at('/etc/dconf/db/wallpaper-carousel')
    helper=at(HELPER)
    if action=='plan':
        print('Instalar código root-owned em',ext)
        print('Adicionar system-db:wallpaper-carousel ao perfil GDM, preservando o conteúdo anterior.')
        print('Imagem pública em',data/'images/current.png','para o usuário',user)
        print('Tema dinâmico do Shell em',data/'theme/gnome-shell.css','para o usuário',user)
        print('Instala o auxiliar de aparência do Bocchi Tweaks. Não reinicia o login.')
        return
    if action in ['remove','update']:
        saved=json.loads(manifest.read_text())
        for path,expected in saved['written'].items():
            target=at(path)
            if not target.is_file() or digest(target.read_bytes())!=expected:
                raise RuntimeError('Arquivo alterado desde a instalação; remoção recusada: '+str(target))
        known={at(p) for p in saved['written']}
        for folder in [ext,keydir]:
            if any(p.is_file() and p not in known for p in folder.rglob('*')):
                raise RuntimeError('Arquivos adicionais; remoção recusada: '+str(folder))
        if action=='update':
            if saved['user']!=user:raise RuntimeError('Usuário diferente da instalação original')
            backup=at('/var/lib/wallpaper-carousel-setup/backups/'+datetime.datetime.now().strftime('%Y%m%d_%H%M%S_%f'))
            backup.mkdir(parents=True,mode=0o700)
            files={ext/name:(SOURCE/'greeter'/name).read_bytes() for name in ['extension.js','metadata.json']}
            files[helper]=Path(__file__).read_bytes()
            originals={p:p.read_bytes() if p.exists() else None for p in [*files,manifest]}
            for path,content in originals.items():
                if content is not None:
                    target=backup/path.name;target.write_bytes(content);target.chmod(0o600)
            try:
                theme=data/'theme';theme.mkdir(exist_ok=True,mode=0o755)
                if root==Path('/'):
                    account=pwd.getpwnam(user)
                    os.chown(theme,account.pw_uid,account.pw_gid)
                for path,content in files.items():
                    atomic(path,content,0o644)
                    saved['written']['/'+str(path.relative_to(root))]=digest(content)
                atomic(manifest,(json.dumps(saved,indent=2)+'\n').encode(),0o600)
            except Exception:
                for path,content in originals.items():
                    if content is None:
                        path.unlink(missing_ok=True)
                    else:
                        atomic(path,content,0o600 if path==manifest else 0o644)
                raise
            print('Complemento atualizado; backup protegido em',backup)
            print('Perfil e imagem preservados. Sem restart; próximo início normal do greeter.')
            return
        # Resolved absolute targets were checked above; no computed broad deletion.
        for folder in [ext,keydir]:shutil.rmtree(folder)
        database.unlink()
        helper.unlink(missing_ok=True)
        remove_theme_copies(root, saved.get("theme_copies", []))
        previous=saved['previous_profile']
        if previous is None:profile.unlink()
        else:profile.write_bytes(base64.b64decode(previous))
        (data/'installed').unlink()
        manifest.rename(state/'removed-manifest.json')
        print('Complemento removido; perfil restaurado. Imagem pública preservada em',data/'images')
        return
    account=pwd.getpwnam(user)
    if any(p.exists() for p in [ext,data,state,keydir,database,helper]):
        raise RuntimeError('Destino já existe; não sobrescrever. Consulte instalação anterior.')
    previous=profile.read_bytes() if profile.exists() else None
    content=(previous or b'user-db:user\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n').decode()
    if 'system-db:wallpaper-carousel' in content:raise RuntimeError('Perfil já contém o complemento')
    lines=content.splitlines()
    insert=next((i+1 for i,line in enumerate(lines) if line.startswith('user-db:')),0)
    lines.insert(insert,'system-db:wallpaper-carousel')
    newprofile=('\n'.join(lines)+'\n').encode()
    payload={
        'metadata.json':(SOURCE/'greeter/metadata.json').read_bytes(),
        'extension.js':(SOURCE/'greeter/extension.js').read_bytes(),
        'images.js':(SOURCE/'greeter/images.js').read_bytes(),
    }
    written={}
    def write(path,bytes_):
        path.parent.mkdir(parents=True,exist_ok=True,mode=0o755)
        path.write_bytes(bytes_);path.chmod(0o644)
        written['/'+str(path.relative_to(root))]=digest(bytes_)
    try:
        state.mkdir(parents=True,mode=0o700)
        data.mkdir(mode=0o755)
        images=data/'images';images.mkdir(mode=0o755)
        theme=data/'theme';theme.mkdir(mode=0o755)
        if root==Path('/'):
            os.chown(images,account.pw_uid,account.pw_gid)
            os.chown(theme,account.pw_uid,account.pw_gid)
        write(data/'installed',b'wallpaper-carousel-gdm-v1\n')
        ext.mkdir(parents=True,mode=0o755)
        for name,bytes_ in payload.items():write(ext/name,bytes_)
        write(keydir/'00-wallpaper-carousel',(
            "[org/gnome/shell]\nenabled-extensions=['"+UUID+"']\ndisable-user-extensions=false\n").encode())
        subprocess.run(['dconf','compile',str(database),str(keydir)],check=True)
        database.chmod(0o644)
        written['/'+str(database.relative_to(root))]=digest(database.read_bytes())
        write(profile,newprofile)
        write(helper,Path(__file__).read_bytes())
        manifest.write_text(json.dumps({'user':user,'written':written,
            'previous_profile':None if previous is None else base64.b64encode(previous).decode()},indent=2)+'\n')
        manifest.chmod(0o600)
    except Exception:
        # Only known new destinations are removed; all are resolved under the checked root.
        for folder in [ext,keydir,data]:
            if folder.exists():shutil.rmtree(folder)
        if database.exists():database.unlink()
        helper.unlink(missing_ok=True)
        if previous is not None:profile.write_bytes(previous)
        elif profile.exists():profile.unlink()
        raise
    print('Instalado. Imagem pública ainda não enviada. Ative a opção nas preferências após revisão.')
    print('GDM não foi reiniciado; será carregado no próximo início do greeter.')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=['plan','install','update','remove','appearance'])
    parser.add_argument('--user')
    parser.add_argument('--settings')
    parser.add_argument('--root',type=Path,default=Path('/'))
    args=parser.parse_args()
    root=args.root.resolve()
    installed=Path(__file__).resolve()==Path(HELPER)
    if installed and (args.action!="appearance" or root!=Path("/") or args.user):
        parser.error("O auxiliar instalado aceita apenas a aparência do usuário autenticado.")
    if args.action!='plan' and root==Path('/') and os.geteuid()!=0:
        sys.exit('Exige autorização administrativa via pkexec; não forneça senha ao agente.')
    if args.action=="appearance":
        if root==Path("/"):
            uid=os.environ.get("PKEXEC_UID")
            if uid is None:
                parser.error("Execute via pkexec.")
            user=pwd.getpwuid(int(uid)).pw_name
        else:
            user=args.user
        set_appearance(root,user,json.loads(args.settings))
    else:
        if not args.user:
            parser.error("--user é obrigatório.")
        run(root,args.action,args.user)
