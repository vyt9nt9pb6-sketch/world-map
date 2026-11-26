package com.yg.worldmap;

import android.app.Activity;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.Toast;

/** 服务器地址设置页。 */
public class SetupActivity extends Activity {

    public static final String EXTRA_CURRENT = "current";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_setup);

        final EditText input = findViewById(R.id.urlInput);
        final Button save = findViewById(R.id.saveBtn);

        String current = getIntent().getStringExtra(EXTRA_CURRENT);
        if (TextUtils.isEmpty(current)) current = Prefs.server(this);
        input.setText(current);
        input.setSelection(input.getText().length());

        save.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String url = Prefs.normalize(input.getText().toString());
                if (TextUtils.isEmpty(url)) {
                    Prefs.setServer(SetupActivity.this, "");
                    Toast.makeText(SetupActivity.this, "已清空，将使用默认地址", Toast.LENGTH_SHORT).show();
                } else {
                    Prefs.setServer(SetupActivity.this, url);
                }
                setResult(RESULT_OK);
                finish();
            }
        });
    }
}
