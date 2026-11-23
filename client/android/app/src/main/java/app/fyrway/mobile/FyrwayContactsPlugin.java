package app.fyrway.mobile;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.provider.ContactsContract;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Opens the phone's own "New contact" screen with the details filled in. The person presses Save,
 * so Fyrway needs no contacts permission and never reads the address book.
 */
@CapacitorPlugin(name = "FyrwayContacts")
public class FyrwayContactsPlugin extends Plugin {
    @PluginMethod
    public void insert(PluginCall call) {
        String phone = call.getString("phone", "");
        if (phone == null || !phone.matches("^\\+[1-9]\\d{7,14}$")) {
            call.reject("The number needs its country code.");
            return;
        }
        Intent i = new Intent(ContactsContract.Intents.Insert.ACTION);
        i.setType(ContactsContract.RawContacts.CONTENT_TYPE);
        i.putExtra(ContactsContract.Intents.Insert.NAME, call.getString("name", ""));
        i.putExtra(ContactsContract.Intents.Insert.PHONE, phone);
        i.putExtra(ContactsContract.Intents.Insert.PHONE_TYPE, ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE);
        put(i, ContactsContract.Intents.Insert.EMAIL, call.getString("email", ""));
        put(i, ContactsContract.Intents.Insert.COMPANY, call.getString("org", ""));
        put(i, ContactsContract.Intents.Insert.JOB_TITLE, call.getString("role", ""));
        // Return to Fyrway after saving instead of showing the contact.
        i.putExtra("finishActivityOnSaveCompleted", true);
        try {
            getActivity().startActivity(i);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No contacts app on this phone.");
        }
    }

    private static void put(Intent i, String key, String value) {
        if (value != null && !value.isEmpty()) i.putExtra(key, value);
    }
}
