"""Opt-in system extension installer. Run via pkexec only after reviewing --plan.

No PAM/theme/service changes, no Shell/GDM restart. --root is for fixture tests.
"""
from pathlib import Path
import argparse,base64,datetime,hashlib,json,os,pwd,shutil,subprocess,sys,tempfile

SOURCE=Path(__file__).resolve().parents[1]
UUID='wallpaper-carousel-greeter@alicerce.local'

def digest(data):return hashlib.sha256(data).hexdigest()

def run(root,action,user):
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
    if action=='plan':
        print('Instalar código root-owned em',ext)
        print('Adicionar system-db:wallpaper-carousel ao perfil GDM, preservando o conteúdo anterior.')
        print('Imagem pública em',data/'images/current.png','para o usuário',user)
        print('Não altera PAM/tema/serviço, não reinicia o login. remove restaura perfil se intacto.')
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
            originals={p:p.read_bytes() for p in [*files,manifest]}
            for path,content in originals.items():
                target=backup/path.name;target.write_bytes(content);target.chmod(0o600)
            def atomic(path,content,mode):
                with tempfile.NamedTemporaryFile(dir=path.parent,prefix='.wc-',delete=False) as file:
                    tmp=Path(file.name);file.write(content);file.flush();os.fsync(file.fileno())
                tmp.chmod(mode);os.replace(tmp,path)
            try:
                for path,content in files.items():
                    atomic(path,content,0o644)
                    saved['written']['/'+str(path.relative_to(root))]=digest(content)
                atomic(manifest,(json.dumps(saved,indent=2)+'\n').encode(),0o600)
            except Exception:
                for path,content in originals.items():atomic(path,content,0o600 if path==manifest else 0o644)
                raise
            print('Complemento atualizado; backup protegido em',backup)
            print('Perfil e imagem preservados. Sem restart; próximo início normal do greeter.')
            return
        # Resolved absolute targets were checked above; no computed broad deletion.
        for folder in [ext,keydir]:shutil.rmtree(folder)
        database.unlink()
        previous=saved['previous_profile']
        if previous is None:profile.unlink()
        else:profile.write_bytes(base64.b64decode(previous))
        (data/'installed').unlink()
        manifest.rename(state/'removed-manifest.json')
        print('Complemento removido; perfil restaurado. Imagem pública preservada em',data/'images')
        return
    account=pwd.getpwnam(user)
    if any(p.exists() for p in [ext,data,state,keydir,database]):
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
        if root==Path('/'):os.chown(images,account.pw_uid,account.pw_gid)
        write(data/'installed',b'wallpaper-carousel-gdm-v1\n')
        ext.mkdir(parents=True,mode=0o755)
        for name,bytes_ in payload.items():write(ext/name,bytes_)
        write(keydir/'00-wallpaper-carousel',(
            "[org/gnome/shell]\nenabled-extensions=['"+UUID+"']\ndisable-user-extensions=false\n").encode())
        subprocess.run(['dconf','compile',str(database),str(keydir)],check=True)
        database.chmod(0o644)
        written['/'+str(database.relative_to(root))]=digest(database.read_bytes())
        write(profile,newprofile)
        manifest.write_text(json.dumps({'user':user,'written':written,
            'previous_profile':None if previous is None else base64.b64encode(previous).decode()},indent=2)+'\n')
        manifest.chmod(0o600)
    except Exception:
        # Only known new destinations are removed; all are resolved under the checked root.
        for folder in [ext,keydir,data]:
            if folder.exists():shutil.rmtree(folder)
        if database.exists():database.unlink()
        if previous is not None:profile.write_bytes(previous)
        elif profile.exists():profile.unlink()
        raise
    print('Instalado. Imagem pública ainda não enviada. Ative a opção nas preferências após revisão.')
    print('GDM não foi reiniciado; será carregado no próximo início do greeter.')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=['plan','install','update','remove'])
    parser.add_argument('--user',required=True)
    parser.add_argument('--root',type=Path,default=Path('/'))
    args=parser.parse_args()
    if args.action!='plan' and args.root.resolve()==Path('/') and os.geteuid()!=0:
        sys.exit('Exige autorização administrativa via pkexec; não forneça senha ao agente.')
    run(args.root,args.action,args.user)
