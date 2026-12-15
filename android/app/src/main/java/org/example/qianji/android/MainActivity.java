package org.example.qianji.android;

import android.app.*;
import android.os.*;
import android.net.Uri;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.content.*;
import android.webkit.*;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.io.*;
import java.util.*;
import org.json.JSONObject;

/** Only the packaged UI runs here. Network access is restricted to the chosen service API. */
public class MainActivity extends Activity {
    private FrameLayout container;
    private WebView web;
    private SharedPreferences settings;
    private ValueCallback<Uri[]> picker;
    private int generation;
    private boolean dark;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        settings = getSharedPreferences("connection", MODE_PRIVATE);
        dark = (getResources().getConfiguration().uiMode & 48) == 32;
        container = new FrameLayout(this);
        container.setBackgroundColor(dark ? 0xff111925 : 0xffe9f1ff);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            container.setOnApplyWindowInsetsListener((v,insets) -> {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() |
                    WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(i.left,i.top,i.right,i.bottom);
                return WindowInsets.CONSUMED;
            });

        }
        setContentView(container);
        if(Build.VERSION.SDK_INT >= 30 && !dark) container.post(() -> {
            WindowInsetsController bars = container.getWindowInsetsController();
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS |
                WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (bars != null) bars.setSystemBarsAppearance(light, light);
        });
        if(Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        String origin = parseOrigin(settings.getString("origin",""));
        if(origin == null) setup(); else open(origin);
    }
    private static String parseOrigin(String address) {
        try {
            URI uri = new URI(address.trim());
            if(uri.getHost()==null || uri.getUserInfo()!=null || uri.getQuery()!=null ||
                uri.getFragment()!=null || uri.getPort()>65535 || uri.getPort()==0 ||
                !uri.getPath().matches("/?")) return null;
            boolean local = BuildConfig.DEBUG && "127.0.0.1".equals(uri.getHost()) &&
                "http".equals(uri.getScheme());
            if(!local && !"https".equals(uri.getScheme())) return null;
            int port = uri.getPort();
            return uri.getScheme()+"://"+uri.getHost().toLowerCase(Locale.ROOT)+
                (port<0 || port==(local?80:443) ? "" : ":"+port);
        } catch(Exception e) { return null; }
    }
    private int dp(int n) { return Math.round(n*getResources().getDisplayMetrics().density); }
    private void pill(View v,int color,int radius) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(radius));
        v.setBackground(bg);
    }
    private TextView label(LinearLayout parent, int text, int size,int color) {
        TextView v = new TextView(this);
        v.setText(text); v.setTextSize(size); v.setTextColor(color);
        v.setPadding(0,dp(12),0,dp(8));
        parent.addView(v);
        return v;
    }
    private void setup() {
        int ink=dark?0xffedf2fb:0xff192637, muted=dark?0xffaebfd5:0xff536982;
        ScrollView scroll = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(24),dp(56),dp(24),dp(28));
        scroll.addView(form);
        container.removeAllViews(); container.addView(scroll);
        label(form,R.string.address,26,ink).setTypeface(Typeface.DEFAULT_BOLD);
        label(form,R.string.tip,14,muted);
        TextView help=label(form,R.string.help,14,dark?0xff93bcff:0xff1864d6);
        help.setMinHeight(dp(48));
        help.setOnClickListener(v->new AlertDialog.Builder(this).setTitle(R.string.address)
            .setMessage(R.string.help_text).setPositiveButton(android.R.string.ok,null).show());
        EditText input=new EditText(this);
        input.setHint("https://qianji.example.org");
        input.setInputType(17);
        input.setSingleLine(); input.setTextColor(ink);input.setHintTextColor(muted);
        input.setTextSize(16); input.setPadding(dp(14),0,dp(14),0);
        pill(input,dark?0xff293950:Color.WHITE,14);
        form.addView(input,-1,dp(50));
        Button connect=new Button(this);
        connect.setText(R.string.connect);connect.setAllCaps(false);connect.setTextColor(Color.WHITE);
        pill(connect,0xff1864d6,24);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(48));
        p.topMargin=dp(24); form.addView(connect,p);
        TextView message=new TextView(this);message.setPadding(0,dp(16),0,0);
        message.setTextColor(dark?0xffffa8ae:0xffae2943);form.addView(message);
        input.setImeOptions(EditorInfo.IME_ACTION_GO);
        input.setOnEditorActionListener((v,id,event)->id==EditorInfo.IME_ACTION_GO && connect.isEnabled() && connect.performClick());
        connect.setOnClickListener(v->{
            String origin=parseOrigin(input.getText().toString());
            if(origin==null){message.setText(R.string.invalid);return;}
            int ticket=++generation;
            connect.setEnabled(false);input.setEnabled(false);message.setText("…");
            new Thread(()->{
                boolean valid=false;
                HttpURLConnection c=null;
                try {
                    c=(HttpURLConnection)new URL(origin+"/api/health").openConnection();
                    c.setConnectTimeout(8000);c.setReadTimeout(8000);
                    c.setInstanceFollowRedirects(false);
                    if(c.getResponseCode()==200) try(InputStream in=c.getInputStream()){
                        byte[] bytes=new byte[8192];int n=0,count;
                        while(n<bytes.length && (count=in.read(bytes,n,bytes.length-n))>0)n+=count;
                        JSONObject health=new JSONObject(new String(bytes,0,n,"UTF-8"));
                        valid=health.optBoolean("ok") && health.has("schema") && health.has("version");
                    }
                } catch(Exception ignored) {} finally { if(c!=null)c.disconnect(); }
                boolean ready=valid;
                runOnUiThread(()->{
                    if(ticket!=generation || isFinishing() || isDestroyed())return;
                    if(ready){settings.edit().putString("origin",origin).apply();open(origin);}
                    else {message.setText(R.string.error);connect.setEnabled(true);input.setEnabled(true);}
                });
            }).start();
        });
    }

    private void disconnect() {
        new AlertDialog.Builder(this).setTitle(R.string.disconnect).setMessage(R.string.leave)
            .setNegativeButton(android.R.string.cancel,null)
            .setPositiveButton(R.string.disconnect,(dialog,which)->{
                settings.edit().clear().apply();
                destroyWeb();
                WebStorage.getInstance().deleteAllData();
                CookieManager.getInstance().removeAllCookies(ok->setup());
            }).show();
    }
    private static WebResourceResponse blocked(){
        return new WebResourceResponse("text/plain","utf-8",403,"Blocked",Collections.emptyMap(),
            new ByteArrayInputStream(new byte[0]));
    }
    private void open(String origin){
        web=new WebView(this);
        WebSettings s=web.getSettings();
        s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest req){
                if(req.isForMainFrame() && req.hasGesture() && req.getUrl().toString().equals(origin+"/change-server"))
                    disconnect();
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest req){
                Uri u=req.getUrl();
                if(!u.toString().startsWith(origin+"/")) return blocked();
                String file=u.getPath();
                if(file==null || file.contains("..") || file.contains("\\"))return blocked();
                if(file.startsWith("/api/") && !req.isForMainFrame())return null;
                if(!"GET".equals(req.getMethod()))return blocked();
                if("/".equals(file))file="/index.html";
                String ext=file.substring(file.lastIndexOf('.')+1);
                String type=switch(ext){
                    case "html"->"text/html";case "js"->"application/javascript";case "css"->"text/css";
                    case "png"->"image/png";case "svg"->"image/svg+xml";case "woff2"->"font/woff2";
                    default->null;
                };
                if(type==null)return blocked();
                try {
                    Map<String,String> h=new HashMap<>();
                    h.put("Cache-Control","no-store");h.put("X-Content-Type-Options","nosniff");
                    h.put("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'none'");
                    return new WebResourceResponse(type,"UTF-8",200,"OK",h,getAssets().open(file.substring(1)));
                }catch(IOException ex){return blocked();}
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView v,ValueCallback<Uri[]> cb,FileChooserParams p){
                if(picker!=null) return false;
                picker=cb;
                Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE,p.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
                try{startActivityForResult(i,31);}catch(ActivityNotFoundException e){picker=null;cb.onReceiveValue(null);}
                return true;
            }
        });
        container.removeAllViews();container.addView(web);web.loadUrl(origin+"/");
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request!=31 || picker==null)return;
        List<Uri> files=new ArrayList<>();
        if(result==RESULT_OK && data!=null){
            ClipData clip=data.getClipData();
            if(clip!=null)for(int i=0;i<Math.min(10,clip.getItemCount());i++)files.add(clip.getItemAt(i).getUri());
            else files.add(data.getData());
        }
        files.removeIf(u->u==null || !"content".equals(u.getScheme()));
        picker.onReceiveValue(files.isEmpty()?null:files.toArray(new Uri[0]));picker=null;
    }
    private void back(){
        WebView current=web;
        if(current==null){finish();return;}
        current.evaluateJavascript("window.dispatchEvent(new Event('qianji-back',{cancelable:true}))",
            result->{if(web==current && !"false".equals(result))moveTaskToBack(true);});
    }
    @Override public void onBackPressed(){back();}
    @Override protected void onPause(){
        if(web!=null){web.evaluateJavascript("window.dispatchEvent(new Event('qianji-pause'))",null);web.onPause();}
        CookieManager.getInstance().flush();super.onPause();
    }
    @Override protected void onResume(){super.onResume();if(web!=null){web.onResume();web.evaluateJavascript("window.dispatchEvent(new Event(\u0027qianji-resume\u0027))",null);}}
    private void destroyWeb(){
        generation++;
        if(picker!=null){picker.onReceiveValue(null);picker=null;}
        if(web!=null){container.removeView(web);web.destroy();web=null;}
    }
    @Override protected void onDestroy(){destroyWeb();super.onDestroy();}
}
